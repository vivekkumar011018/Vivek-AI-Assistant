import { memo, useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { copyTextSafely } from '../utils/clipboard';
import {
  getLanguageDisplayLabel,
  highlightCodeLines,
  normalizeLanguage,
} from '../utils/codeHighlight';

function sanitizeHref(rawHref) {
  if (typeof rawHref !== 'string') return null;
  try {
    const parsed = new URL(rawHref.trim());
    if (['https:', 'http:', 'mailto:'].includes(parsed.protocol)) {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function CodeBlock({ children, className }) {
  const [copied, setCopied] = useState(false);
  const [wrapLines, setWrapLines] = useState(false);
  const match = /language-([\w+-]+)/.exec(className || '');
  const language = normalizeLanguage(match ? match[1] : 'text');
  const displayLang = getLanguageDisplayLabel(language);
  const codeString = String(children).replace(/\n$/, '');

  const highlightedLines = useMemo(
    () => highlightCodeLines(codeString, language),
    [codeString, language]
  );

  const handleCopy = async () => {
    const ok = await copyTextSafely(codeString);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <div className="code-block-wrapper">
      <div className="code-block-header">
        <div className="code-block-header-left">
          <span className="code-window-dots" aria-hidden="true">
            <span className="code-dot code-dot-red" />
            <span className="code-dot code-dot-amber" />
            <span className="code-dot code-dot-green" />
          </span>
          <span className="code-block-lang">{displayLang}</span>
          <span className="code-block-lines-count">
            {highlightedLines.length} {highlightedLines.length === 1 ? 'line' : 'lines'}
          </span>
        </div>
        <div className="code-block-header-actions">
          <button
            type="button"
            className={`code-copy-btn ${wrapLines ? 'code-btn-active' : ''}`}
            onClick={() => setWrapLines((w) => !w)}
            data-tip={wrapLines ? 'Disable line wrap' : 'Wrap long lines'}
          >
            {wrapLines ? '↩ Wrapped' : '↩ Wrap'}
          </button>
          <button
            type="button"
            className="code-copy-btn"
            onClick={handleCopy}
            data-tip="Copy code to clipboard"
          >
            {copied ? '✓ Copied' : '📋 Copy'}
          </button>
        </div>
      </div>
      <div className={`code-block-body ${wrapLines ? 'code-block-wrap' : ''}`}>
        <pre className="code-block-pre">
          <code className="code-block-code">
            {highlightedLines.map((lineTokens, lineIdx) => (
              <span key={lineIdx} className="code-line">
                <span className="code-line-num" aria-hidden="true">
                  {lineIdx + 1}
                </span>
                <span className="code-line-content">
                  {lineTokens.length === 0
                    ? '\u00A0'
                    : lineTokens.map((tok, tokIdx) =>
                        tok.type === 'plain' ? (
                          tok.value
                        ) : (
                          <span key={tokIdx} className={`tok-${tok.type}`}>
                            {tok.value}
                          </span>
                        )
                      )}
                </span>
              </span>
            ))}
          </code>
        </pre>
      </div>
    </div>
  );
}

function MarkdownMessage({ content }) {
  return (
    <div className="markdown-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre({ children }) {
            return <>{children}</>;
          },
          code({ className, children, ...props }) {
            const text = String(children);
            const isBlock = Boolean(className) || text.includes('\n');
            if (isBlock) {
              return <CodeBlock className={className}>{children}</CodeBlock>;
            }
            return (
              <code className="inline-code" {...props}>
                {children}
              </code>
            );
          },
          a({ href, children, ...props }) {
            const safeHref = sanitizeHref(href);
            if (!safeHref) {
              return <span className="markdown-link">{children}</span>;
            }
            return (
              <a
                href={safeHref}
                target="_blank"
                rel="noopener noreferrer"
                className="markdown-link"
                {...props}
              >
                {children}
              </a>
            );
          },
          table({ children }) {
            return (
              <div className="markdown-table-wrapper">
                <table className="markdown-table">{children}</table>
              </div>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

export default memo(MarkdownMessage);
