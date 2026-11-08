import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MarkdownView } from './markdown-view.js';

describe('MarkdownView', () => {
  it('renders headers and paragraphs', () => {
    const md = '# Heading 1\n## Heading 2\n### Heading 3\nThis is a paragraph.';
    render(<MarkdownView content={md} />);

    expect(screen.getByRole('heading', { level: 2, name: 'Heading 1' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'Heading 2' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 4, name: 'Heading 3' })).toBeTruthy();
    expect(screen.getByText('This is a paragraph.')).toBeTruthy();
  });

  it('renders inline bold, italic, code, and links', () => {
    const md =
      'Check **bold text**, *italic text*, `inline_code()` and [Docs](https://example.com).';
    render(<MarkdownView content={md} />);

    expect(screen.getByText('bold text').tagName.toLowerCase()).toBe('strong');
    expect(screen.getByText('italic text').tagName.toLowerCase()).toBe('em');
    expect(screen.getByText('inline_code()').tagName.toLowerCase()).toBe('code');
    const link = screen.getByRole('link', { name: 'Docs' });
    expect(link.getAttribute('href')).toBe('https://example.com');
    expect(link.getAttribute('target')).toBe('_blank');
  });

  it('renders lists and blockquotes', () => {
    const md = '> Important safety note\n\n* Item 1\n* Item 2\n\n1. Step one\n2. Step two';
    const { container } = render(<MarkdownView content={md} />);

    expect(screen.getByText('Important safety note')).toBeTruthy();
    expect(container.querySelector('blockquote')).toBeTruthy();
    expect(container.querySelectorAll('ul li')).toHaveLength(2);
    expect(container.querySelectorAll('ol li')).toHaveLength(2);
  });

  it('renders fenced code blocks with copy to clipboard button', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, {
      clipboard: {
        writeText: writeTextMock
      }
    });

    const md = '```typescript\nconst a: number = 42;\nconsole.log(a);\n```';
    render(<MarkdownView content={md} />);

    expect(screen.getByText('typescript')).toBeTruthy();
    expect(screen.getByText(/const a: number = 42;/)).toBeTruthy();

    const copyBtn = screen.getByTitle('Copy code to clipboard');
    expect(copyBtn.textContent).toContain('Copy');

    fireEvent.click(copyBtn);
    expect(writeTextMock).toHaveBeenCalledWith('const a: number = 42;\nconsole.log(a);');
    expect(screen.getByText('✓ Copied')).toBeTruthy();
  });
});
