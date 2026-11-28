import Foundation
import ScreenCaptureKit
import AVFoundation
import CoreMedia

// Native macOS ScreenCaptureKit System/App Audio Capturer for Vivek AI
// Outputs raw 16kHz, 16-bit signed integer, mono PCM audio frames to stdout.
// Status/diagnostic JSON events are written to stderr.

func emitEvent(_ type: String, _ message: String = "", extra: [String: Any] = [:]) {
    var payload: [String: Any] = ["type": type, "message": message]
    for (k, v) in extra { payload[k] = v }
    if let data = try? JSONSerialization.data(withJSONObject: payload),
       let str = String(data: data, encoding: .utf8) {
        FileHandle.standardError.write((str + "\n").data(using: .utf8)!)
    }
}

class AudioCaptureDelegate: NSObject, SCStreamOutput, SCStreamDelegate {
    private let targetSampleRate: Double = 16000.0
    private var converter: AVAudioConverter?
    private let targetFormat = AVAudioFormat(
        commonFormat: .pcmFormatInt16,
        sampleRate: 16000.0,
        channels: 1,
        interleaved: true
    )!

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .audio else { return }
        guard CMSampleBufferDataIsReady(sampleBuffer) else { return }

        guard let formatDesc = CMSampleBufferGetFormatDescription(sampleBuffer),
              let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(formatDesc) else {
            return
        }

        let inputSampleRate = asbd.pointee.mSampleRate
        let inputChannels = asbd.pointee.mChannelsPerFrame
        guard inputSampleRate > 0, inputChannels > 0 else { return }

        var blockBuffer: CMBlockBuffer?
        var bufferListSize = MemoryLayout<AudioBufferList>.size

        // Handle multi-buffer (non-interleaved) audio properly by querying required size first
        CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer,
            bufferListSizeNeededOut: &bufferListSize,
            bufferListOut: nil,
            bufferListSize: 0,
            blockBufferAllocator: nil,
            blockBufferMemoryAllocator: nil,
            flags: 0,
            blockBufferOut: nil
        )

        let rawPtr = UnsafeMutableRawPointer.allocate(byteCount: bufferListSize, alignment: MemoryLayout<AudioBufferList>.alignment)
        defer { rawPtr.deallocate() }
        let ablPtr = rawPtr.assumingMemoryBound(to: AudioBufferList.self)

        let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer,
            bufferListSizeNeededOut: nil,
            bufferListOut: ablPtr,
            bufferListSize: bufferListSize,
            blockBufferAllocator: kCFAllocatorDefault,
            blockBufferMemoryAllocator: kCFAllocatorDefault,
            flags: kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment,
            blockBufferOut: &blockBuffer
        )

        guard status == noErr else { return }

        let numFrames = CMSampleBufferGetNumSamples(sampleBuffer)
        guard numFrames > 0 else { return }

        guard let inputFormat = AVAudioFormat(streamDescription: asbd),
              let inputBuffer = AVAudioPCMBuffer(pcmFormat: inputFormat, frameCapacity: AVAudioFrameCount(numFrames)) else {
            return
        }
        inputBuffer.frameLength = AVAudioFrameCount(numFrames)

        let srcList = UnsafeMutableAudioBufferListPointer(ablPtr)
        let dstList = UnsafeMutableAudioBufferListPointer(inputBuffer.mutableAudioBufferList)
        for i in 0..<min(srcList.count, dstList.count) {
            if let srcData = srcList[i].mData, let dstData = dstList[i].mData {
                let bytesToCopy = min(Int(srcList[i].mDataByteSize), Int(dstList[i].mDataByteSize))
                memcpy(dstData, srcData, bytesToCopy)
                dstList[i].mDataByteSize = UInt32(bytesToCopy)
            }
        }

        if converter == nil || converter?.inputFormat != inputFormat {
            converter = AVAudioConverter(from: inputFormat, to: targetFormat)
        }
        guard let conv = converter else { return }

        let ratio = targetSampleRate / inputFormat.sampleRate
        let outCapacity = AVAudioFrameCount(ceil(Double(numFrames) * ratio)) + 16
        guard let outBuffer = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: outCapacity) else { return }

        var error: NSError?
        var inputConsumed = false
        let convStatus = conv.convert(to: outBuffer, error: &error) { _, outStatus in
            if inputConsumed {
                outStatus.pointee = .noDataNow
                return nil
            }
            inputConsumed = true
            outStatus.pointee = .haveData
            return inputBuffer
        }

        if convStatus == .error || error != nil {
            return
        }

        let frameCount = Int(outBuffer.frameLength)
        if frameCount > 0, let int16Ptr = outBuffer.int16ChannelData?[0] {
            let byteCount = frameCount * MemoryLayout<Int16>.size
            let data = Data(bytes: int16Ptr, count: byteCount)
            FileHandle.standardOutput.write(data)
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        emitEvent("error", "Stream stopped: \(error.localizedDescription)")
        exit(1)
    }
}

@main
struct SystemAudioCLI {
    static func main() async {
        // Disable stdout buffering
        setbuf(stdout, nil)
        setbuf(stderr, nil)

        // Optional CLI arg: --app="Microsoft Teams" or --list-apps
        let args = CommandLine.arguments
        let listAppsOnly = args.contains("--list-apps")
        var targetAppFilter: String? = nil
        for arg in args {
            if arg.hasPrefix("--app=") {
                targetAppFilter = String(arg.dropFirst("--app=".count)).trimmingCharacters(in: .whitespacesAndNewlines)
            }
        }

        do {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)

            if listAppsOnly {
                let apps = content.applications
                    .filter { !$0.applicationName.isEmpty }
                    .map { ["name": $0.applicationName, "bundleId": $0.bundleIdentifier, "pid": $0.processID] }
                emitEvent("apps", "Listed running apps", extra: ["apps": apps])
                exit(0)
            }

            guard let display = content.displays.first else {
                emitEvent("error", "No display found for ScreenCaptureKit")
                exit(1)
            }

            let filter: SCContentFilter
            var activeModeDesc = "All System Audio (Headphones / Speakers)"

            if let appQuery = targetAppFilter, !appQuery.isEmpty, appQuery.lowercased() != "all" {
                let matchedApps = content.applications.filter { app in
                    app.applicationName.localizedCaseInsensitiveContains(appQuery) ||
                    app.bundleIdentifier.localizedCaseInsensitiveContains(appQuery)
                }
                if !matchedApps.isEmpty {
                    filter = SCContentFilter(display: display, including: matchedApps, exceptingWindows: [])
                    activeModeDesc = "Isolated App: \(matchedApps.map { $0.applicationName }.joined(separator: ", "))"
                } else {
                    emitEvent("warning", "App '\(appQuery)' not currently running, capturing all system audio instead.")
                    filter = SCContentFilter(display: display, excludingWindows: [])
                }
            } else {
                filter = SCContentFilter(display: display, excludingWindows: [])
            }

            let config = SCStreamConfiguration()
            // Minimal video footprint (ScreenCaptureKit requires video dimensions even when focused on audio)
            config.width = 128
            config.height = 128
            config.queueDepth = 3
            config.minimumFrameInterval = CMTime(value: 1, timescale: 1) // 1 fps minimal overhead
            config.showsCursor = false

            // High-quality isolated system audio capture
            config.capturesAudio = true
            config.excludesCurrentProcessAudio = true
            config.sampleRate = 48000
            config.channelCount = 2

            let delegate = AudioCaptureDelegate()
            let stream = SCStream(filter: filter, configuration: config, delegate: delegate)

            let audioQueue = DispatchQueue(label: "com.vivekai.systemaudio", qos: .userInteractive)
            try stream.addStreamOutput(delegate, type: .audio, sampleHandlerQueue: audioQueue)
            // Add dummy screen handler to prevent queue warnings
            try stream.addStreamOutput(delegate, type: .screen, sampleHandlerQueue: DispatchQueue(label: "com.vivekai.dummyvideo"))

            try await stream.startCapture()
            emitEvent("started", activeModeDesc)

            // Keep alive cleanly until SIGTERM/SIGINT
            signal(SIGTERM) { _ in exit(0) }
            signal(SIGINT) { _ in exit(0) }
            while true {
                try await Task.sleep(nanoseconds: 1_000_000_000)
            }
        } catch {
            emitEvent("error", error.localizedDescription)
            exit(1)
        }
    }
}
