import Foundation
import PDFKit

struct OutputPayload: Encodable {
    let success: Bool
    let pages: Int
    let text: String
    let error: String?
}

func emit(_ payload: OutputPayload) {
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(payload),
       let json = String(data: data, encoding: .utf8) {
        print(json)
    }
}

guard CommandLine.arguments.count >= 2 else {
    emit(OutputPayload(success: false, pages: 0, text: "", error: "Missing PDF file path"))
    exit(1)
}

let filePath = CommandLine.arguments[1]
let url = URL(fileURLWithPath: filePath)

guard let doc = PDFDocument(url: url) else {
    emit(OutputPayload(success: false, pages: 0, text: "", error: "Could not open PDF file"))
    exit(1)
}

let pageCount = doc.pageCount
if pageCount == 0 {
    emit(OutputPayload(success: false, pages: 0, text: "", error: "PDF has no readable pages"))
    exit(1)
}

var pageTexts: [String] = []
for i in 0..<pageCount {
    if let page = doc.page(at: i), let raw = page.string {
        let cleaned = raw
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if !cleaned.isEmpty {
            pageTexts.append(cleaned)
        }
    }
}

let combined = pageTexts.joined(separator: "\n\n")
if combined.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    emit(OutputPayload(success: false, pages: pageCount, text: "", error: "No selectable text found (this PDF may be a scanned image). Try pasting text or exporting searchable PDF."))
    exit(0)
}

emit(OutputPayload(success: true, pages: pageCount, text: combined, error: nil))
