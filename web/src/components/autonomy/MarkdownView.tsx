import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export function MarkdownView({ text, className = '' }: { text: string; className?: string }) {
  return (
    <div className={`lt-markdown ${className}`}>
      <Markdown remarkPlugins={[remarkGfm]} skipHtml components={{
        a: ({href, children}) => href?.match(/^https?:\/\//i)
          ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
        img: ({alt}) => <span>{alt}</span>,
        table: ({children}) => <div className="overflow-x-auto"><table>{children}</table></div>,
      }}>{text}</Markdown>
    </div>
  );
}
