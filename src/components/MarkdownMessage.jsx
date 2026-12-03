import { memo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { copyTextSafely } from '../utils/clipboard';
import { matchRenderedBlockToCheckpoint } from '../utils/spokenProgress';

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

function extractPlainText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractPlainText).join('');
  if (typeof node === 'object' && node.props && node.props.children !== undefined) {
    return extractPlainText(node.props.children);
  }
  return '';
}

function CodeBlock({ children, className }) {
  const [copied, setCopied] = useState(false);
  const match = /language-(\w+)/.exec(className || '');
  const language = match ? match[1] : 'text';
  const codeString = String(children).replace(/\n$/, '');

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
        <span className="code-block-lang">{language}</span>
        <button
          type="button"
          className="code-copy-btn"
          onClick={handleCopy}
          data-tip="Copy code to clipboard"
        >
          {copied ? '✓ Copied' : '📋 Copy'}
        </button>
      </div>
      <pre className="code-block-pre">
        <code>{codeString}</code>
      </pre>
    </div>
  );
}

function MarkdownMessage({ content, spokenProgress = null, rescueTargetId = null }) {
  const checkpoints = spokenProgress?.checkpoints;
  const hasTracking = Array.isArray(checkpoints) && checkpoints.length > 0 && spokenProgress.coveredCount > 0 || Boolean(rescueTargetId) || Boolean(spokenProgress?.hasSpoken);

  const getSpokenBlockClass = (children) => {
    if (!hasTracking || !checkpoints) return '';
    const plain = extractPlainText(children);
    const matched = matchRenderedBlockToCheckpoint(plain, checkpoints);
    if (!matched) return '';
    if (matched.status === 'covered') return 'spoken-item-covered';
    if (rescueTargetId && matched.id === rescueTargetId) return 'spoken-item-rescue';
    if (matched.status === 'partial') return 'spoken-item-active';
    return '';
  };

  return (
    <div className="markdown-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          li({ children, ...props }) {
            const cls = getSpokenBlockClass(children);
            return (
              <li className={cls || undefined} {...props}>
                {children}
              </li>
            );
          },
          p({ children, ...props }) {
            const cls = getSpokenBlockClass(children);
            return (
              <p className={cls || undefined} {...props}>
                {children}
              </p>
            );
          },
          code({ inline, className, children, ...props }) {
            const hasNewlines = String(children).includes('\n');
            if (!inline && (className || hasNewlines)) {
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
