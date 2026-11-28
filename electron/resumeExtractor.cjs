const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const { validateResumePath } = require('./security.cjs');

const MAX_EXTRACTED_CHARS = 12000;
const SUBPROCESS_TIMEOUT_MS = 15000;

function cleanExtractedText(raw = '') {
  return String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\0').join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Pure-JS RTF -> plain text converter so .rtf resumes work on Windows & Linux too.
 */
function stripRtfToText(rtf = '') {
  const input = String(rtf || '');
  if (!input.trim().startsWith('{\\rtf')) {
    return cleanExtractedText(input);
  }
  const skipDestinations = new Set([
    'fonttbl',
    'colortbl',
    'stylesheet',
    'info',
    'pict',
    'object',
    'header',
    'footer',
    'headerl',
    'headerr',
    'headerf',
    'footerl',
    'footerr',
    'footerf',
    'fldinst',
    '*',
  ]);
  const stack = [];
  let ucSkip = 1;
  let ignorable = false;
  let out = '';

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '{') {
      stack.push({ ucSkip, ignorable });
      continue;
    }
    if (ch === '}') {
      const prev = stack.pop();
      if (prev) {
        ucSkip = prev.ucSkip;
        ignorable = prev.ignorable;
      }
      continue;
    }
    if (ch === '\\') {
      const next = input[i + 1];
      if (!next) break;
      if (next === '\\' || next === '{' || next === '}') {
        if (!ignorable) out += next;
        i++;
        continue;
      }
      if (next === '*') {
        ignorable = true;
        i++;
        continue;
      }
      if (next === "'") {
        const hex = input.slice(i + 2, i + 4);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          if (!ignorable) out += String.fromCharCode(parseInt(hex, 16));
          i += 3;
          continue;
        }
      }
      if (next === '\n' || next === '\r') {
        if (!ignorable) out += '\n';
        i++;
        continue;
      }
      if (next === '~') {
        if (!ignorable) out += ' ';
        i++;
        continue;
      }
      // Control word: \[a-zA-Z]+(-?\d+)?[ ]?
      const rest = input.slice(i + 1);
      const match = rest.match(/^([a-zA-Z]+)(-?\d+)? ?/);
      if (match) {
        const word = match[1];
        const param = match[2] !== undefined ? Number(match[2]) : null;
        i += match[0].length;
        if (skipDestinations.has(word)) {
          ignorable = true;
        } else if (word === 'uc' && param !== null) {
          ucSkip = Math.max(0, param);
        } else if (word === 'u' && param !== null) {
          if (!ignorable) {
            const codePoint = param < 0 ? param + 65536 : param;
            out += String.fromCharCode(codePoint);
          }
          // Skip fallback ANSI characters after \uN
          for (let s = 0; s < ucSkip && i + 1 < input.length; s++) {
            if (input[i + 1] === '{' || input[i + 1] === '}' || input[i + 1] === '\\') break;
            i++;
          }
        } else if (!ignorable) {
          if (word === 'par' || word === 'line') out += '\n';
          else if (word === 'tab') out += '\t';
          else if (word === 'emdash') out += '—';
          else if (word === 'endash') out += '–';
          else if (word === 'lquote' || word === 'rquote') out += "'";
          else if (word === 'ldblquote' || word === 'rdblquote') out += '"';
          else if (word === 'bullet') out += '•';
        }
        continue;
      }
      i++;
      continue;
    }
    if (ch === '\r' || ch === '\n') continue;
    if (!ignorable) out += ch;
  }

  return cleanExtractedText(out);
}

async function extractPdfViaNativeSwift(filePath) {
  const pdfBin = path.join(__dirname, 'native', 'extract-pdf');
  if (process.platform !== 'darwin' || !fs.existsSync(pdfBin)) {
    return null;
  }
  return await new Promise((resolve) => {
    execFile(pdfBin, [filePath], { maxBuffer: 5 * 1024 * 1024, timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL' }, (err, stdout) => {
      try {
        const parsed = JSON.parse((stdout || '').trim());
        if (parsed.success && parsed.text) {
          return resolve({
            success: true,
            pages: parsed.pages || 1,
            text: cleanExtractedText(parsed.text),
          });
        }
        return resolve({
          success: false,
          error: parsed.error || null,
          pages: parsed.pages || 0,
        });
      } catch {
        return resolve(err ? null : null);
      }
    });
  });
}

async function extractPdfViaUnpdf(filePath) {
  const { extractText } = await import('unpdf');
  const fileBuffer = fs.readFileSync(filePath);
  const { totalPages, text } = await extractText(new Uint8Array(fileBuffer), {
    mergePages: false,
  });
  const pagesArray = Array.isArray(text) ? text : [String(text || '')];
  const combined = cleanExtractedText(pagesArray.filter(Boolean).join('\n\n'));
  const pageCount = totalPages || pagesArray.length || 1;
  if (!combined) {
    return {
      success: false,
      pages: pageCount,
      error:
        'No selectable text found (this PDF may be a scanned image). Try pasting text or exporting a searchable PDF.',
    };
  }
  return {
    success: true,
    pages: pageCount,
    text: combined,
  };
}

async function extractWithTextutil(filePath) {
  if (process.platform !== 'darwin' || !fs.existsSync('/usr/bin/textutil')) {
    return null;
  }
  return await new Promise((resolve) => {
    execFile(
      '/usr/bin/textutil',
      ['-convert', 'txt', '-stdout', filePath],
      { maxBuffer: 5 * 1024 * 1024, timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL' },
      (err, stdout) => {
        if (err) {
          return resolve({ success: false, error: err.message });
        }
        const cleaned = cleanExtractedText(stdout || '');
        if (!cleaned) {
          return resolve({ success: false, error: 'Document contains no readable text.' });
        }
        return resolve({ success: true, pages: 1, text: cleaned });
      }
    );
  });
}

async function extractResumeFromFile(filePath, options = {}) {
  const platform = options.platform || process.platform;
  const checked = validateResumePath(filePath);
  if (!checked.ok) {
    return { success: false, error: checked.error };
  }
  const safePath = checked.filePath;
  const ext = checked.ext;
  const fileName = checked.fileName;

  if (ext === '.pdf') {
    if (platform === 'darwin' && !options.forceJsPdf) {
      const nativeRes = await extractPdfViaNativeSwift(safePath);
      if (nativeRes?.success && nativeRes.text) {
        return {
          success: true,
          fileName,
          pages: nativeRes.pages || 1,
          text: nativeRes.text.slice(0, MAX_EXTRACTED_CHARS),
        };
      }
    }
    try {
      const jsRes = await extractPdfViaUnpdf(safePath);
      if (jsRes.success && jsRes.text) {
        return {
          success: true,
          fileName,
          pages: jsRes.pages || 1,
          text: jsRes.text.slice(0, MAX_EXTRACTED_CHARS),
        };
      }
      return { success: false, error: jsRes.error || 'Could not extract text from PDF.' };
    } catch (pdfErr) {
      return { success: false, error: pdfErr?.message || 'PDF extraction failed.' };
    }
  }

  if (ext === '.docx') {
    try {
      const mammoth = require('mammoth');
      const result = await mammoth.extractRawText({ path: filePath });
      const cleaned = cleanExtractedText(result?.value || '');
      if (cleaned) {
        return {
          success: true,
          fileName,
          pages: 1,
          text: cleaned.slice(0, MAX_EXTRACTED_CHARS),
        };
      }
    } catch (docxErr) {
      if (platform === 'darwin') {
        const fallback = await extractWithTextutil(safePath);
        if (fallback?.success) {
          return {
            success: true,
            fileName,
            pages: 1,
            text: fallback.text.slice(0, MAX_EXTRACTED_CHARS),
          };
        }
      }
      return { success: false, error: 'Could not parse DOCX: ' + (docxErr?.message || 'Unknown error') };
    }
    return { success: false, error: 'Document contains no readable text.' };
  }

  if (ext === '.rtf') {
    if (platform === 'darwin') {
      const macRes = await extractWithTextutil(safePath);
      if (macRes?.success) {
        return {
          success: true,
          fileName,
          pages: 1,
          text: macRes.text.slice(0, MAX_EXTRACTED_CHARS),
        };
      }
    }
    try {
      const raw = fs.readFileSync(safePath, 'utf-8');
      const cleaned = stripRtfToText(raw);
      if (!cleaned) {
        return { success: false, error: 'Document contains no readable text.' };
      }
      return {
        success: true,
        fileName,
        pages: 1,
        text: cleaned.slice(0, MAX_EXTRACTED_CHARS),
      };
    } catch (rtfErr) {
      return { success: false, error: 'Could not parse RTF: ' + rtfErr.message };
    }
  }

  if (ext === '.doc' || ext === '.odt') {
    if (platform === 'darwin') {
      const macRes = await extractWithTextutil(safePath);
      if (macRes?.success) {
        return {
          success: true,
          fileName,
          pages: 1,
          text: macRes.text.slice(0, MAX_EXTRACTED_CHARS),
        };
      }
      return { success: false, error: 'Could not parse document: ' + (macRes?.error || 'Unknown error') };
    }
    return {
      success: false,
      error: `Legacy ${ext.toUpperCase()} format requires macOS textutil. On Windows, please export as .pdf, .docx, or .txt.`,
    };
  }

  try {
    const content = cleanExtractedText(fs.readFileSync(safePath, 'utf-8'));
    if (!content) {
      return { success: false, error: 'File is empty.' };
    }
    return {
      success: true,
      fileName,
      pages: 1,
      text: content.slice(0, MAX_EXTRACTED_CHARS),
    };
  } catch (readErr) {
    return { success: false, error: readErr.message };
  }
}

module.exports = {
  extractResumeFromFile,
  stripRtfToText,
  cleanExtractedText,
};
