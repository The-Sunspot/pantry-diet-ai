import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

interface SimpleMarkdownTextProps {
  content: string;
  textColor?: string;
}

/**
 * 零第三方依赖的极简原生 Markdown 渲染组件（< 6KB）：
 * 原生支持 #/##/### 标题、**加粗**、*斜体*、`行内标签`、无序/有序列表、> 引用提示块、--- 分割线及 Markdown 表格。
 */
export function SimpleMarkdownText({
  content,
  textColor = '#0F172A',
}: SimpleMarkdownTextProps) {
  const blocks = parseBlocks(content || '');

  return (
    <View style={styles.root}>
      {blocks.map((b, idx) => {
        if (b.type === 'divider') {
          return <View key={idx} style={styles.divider} />;
        }

        if (b.type === 'heading') {
          const hStyle =
            b.level === 1
              ? styles.h1
              : b.level === 2
              ? styles.h2
              : styles.h3;
          return (
            <View
              key={idx}
              style={b.level >= 3 ? styles.h3Wrap : undefined}
            >
              <Text style={[hStyle, { color: textColor }]} selectable>
                {renderInline(b.text, textColor)}
              </Text>
            </View>
          );
        }

        if (b.type === 'quote') {
          return (
            <View key={idx} style={styles.quoteBox}>
              <Text style={styles.quoteText} selectable>
                {renderInline(b.text, '#14532D')}
              </Text>
            </View>
          );
        }

        if (b.type === 'codeblock') {
          return (
            <View key={idx} style={styles.codeBlock}>
              <Text style={styles.codeBlockText} selectable>
                {b.text}
              </Text>
            </View>
          );
        }

        if (b.type === 'list') {
          return (
            <View key={idx} style={styles.listWrap}>
              {b.items.map((it, i) => (
                <View key={i} style={styles.listRow}>
                  <Text style={styles.listMarker}>
                    {it.marker}
                  </Text>
                  <Text
                    style={[styles.paragraph, { flex: 1, color: textColor }]}
                    selectable
                  >
                    {renderInline(it.text, textColor)}
                  </Text>
                </View>
              ))}
            </View>
          );
        }

        if (b.type === 'table') {
          return (
            <ScrollView
              key={idx}
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.tableScroll}
            >
              <View style={styles.tableBox}>
                {b.rows.map((row, rIdx) => {
                  const isHeader = rIdx === 0;
                  return (
                    <View
                      key={rIdx}
                      style={[
                        styles.tableRow,
                        isHeader && styles.tableHeaderRow,
                        rIdx === b.rows.length - 1 && { borderBottomWidth: 0 },
                      ]}
                    >
                      {row.map((cell, cIdx) => (
                        <View key={cIdx} style={styles.tableCell}>
                          <Text
                            style={[
                              styles.tableCellText,
                              isHeader && styles.tableHeaderText,
                            ]}
                            selectable
                          >
                            {renderInline(cell, '#0F172A')}
                          </Text>
                        </View>
                      ))}
                    </View>
                  );
                })}
              </View>
            </ScrollView>
          );
        }

        return (
          <Text
            key={idx}
            style={[styles.paragraph, { color: textColor }]}
            selectable
          >
            {renderInline(b.text, textColor)}
          </Text>
        );
      })}
    </View>
  );
}

type MdBlock =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'quote'; text: string }
  | { type: 'divider' }
  | { type: 'codeblock'; text: string }
  | { type: 'list'; items: { marker: string; text: string }[] }
  | { type: 'table'; rows: string[][] };

function isTableSeparatorLine(line: string): boolean {
  return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(line.trim());
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((c) => c.trim());
}

function parseBlocks(raw: string): MdBlock[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: 'codeblock', text: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'divider' });
      i++;
      continue;
    }

    // Heading
    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      const lvl = Math.min(3, hMatch[1].length) as 1 | 2 | 3;
      blocks.push({ type: 'heading', level: lvl, text: hMatch[2].trim() });
      i++;
      continue;
    }

    // Markdown Table
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const rows: string[][] = [splitTableRow(trimmed)];
      i += 2;
      while (i < lines.length && lines[i].trim().includes('|')) {
        if (!isTableSeparatorLine(lines[i])) {
          rows.push(splitTableRow(lines[i]));
        }
        i++;
      }
      blocks.push({ type: 'table', rows });
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'quote', text: qLines.join('\n') });
      continue;
    }

    // Bullet or Numbered List
    const listMatch = trimmed.match(/^([-*•]|\d+\.)\s+(.+)$/);
    if (listMatch) {
      const items: { marker: string; text: string }[] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        const m = cur.match(/^([-*•]|\d+\.)\s+(.+)$/);
        if (!m) break;
        const marker = /^\d+\.$/.test(m[1]) ? m[1] : '•';
        items.push({ marker, text: m[2].trim() });
        i++;
      }
      blocks.push({ type: 'list', items });
      continue;
    }

    // Regular paragraph (merge consecutive plain lines)
    const pLines: string[] = [trimmed];
    i++;
    while (i < lines.length) {
      const nxt = lines[i].trim();
      if (
        !nxt ||
        nxt.startsWith('#') ||
        nxt.startsWith('>') ||
        nxt.startsWith('```') ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(nxt) ||
        /^([-*•]|\d+\.)\s+/.test(nxt) ||
        (nxt.includes('|') &&
          i + 1 < lines.length &&
          isTableSeparatorLine(lines[i + 1]))
      ) {
        break;
      }
      pLines.push(nxt);
      i++;
    }
    blocks.push({ type: 'paragraph', text: pLines.join('\n') });
  }

  return blocks;
}

function renderInline(text: string, baseColor: string): React.ReactNode[] {
  const tokenRegex =
    /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|~~[^~]+~~|\*[^*\n]+\*)/g;
  const parts = text.split(tokenRegex);
  return parts
    .filter((p) => p.length > 0)
    .map((part, idx) => {
      if (
        (part.startsWith('**') && part.endsWith('**')) ||
        (part.startsWith('__') && part.endsWith('__'))
      ) {
        return (
          <Text key={idx} style={[styles.bold, { color: baseColor }]}>
            {part.slice(2, -2)}
          </Text>
        );
      }
      if (part.startsWith('`') && part.endsWith('`')) {
        return (
          <Text key={idx} style={styles.inlineCode}>
            {part.slice(1, -1)}
          </Text>
        );
      }
      if (part.startsWith('~~') && part.endsWith('~~')) {
        return (
          <Text key={idx} style={styles.strike}>
            {part.slice(2, -2)}
          </Text>
        );
      }
      if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
        return (
          <Text key={idx} style={styles.italic}>
            {part.slice(1, -1)}
          </Text>
        );
      }
      return <Text key={idx}>{part}</Text>;
    });
}

const styles = StyleSheet.create({
  root: {
    gap: 8,
  },
  h1: {
    fontSize: 17,
    fontWeight: '800',
    lineHeight: 23,
    marginTop: 2,
  },
  h2: {
    fontSize: 15.5,
    fontWeight: '800',
    lineHeight: 22,
    marginTop: 2,
  },
  h3Wrap: {
    borderLeftWidth: 3,
    borderLeftColor: '#16A34A',
    paddingLeft: 8,
    marginTop: 2,
  },
  h3: {
    fontSize: 14.5,
    fontWeight: '700',
    lineHeight: 20,
  },
  paragraph: {
    fontSize: 14.5,
    lineHeight: 21,
  },
  bold: {
    fontWeight: '800',
  },
  italic: {
    fontStyle: 'italic',
  },
  strike: {
    textDecorationLine: 'line-through',
    color: '#94A3B8',
  },
  inlineCode: {
    backgroundColor: '#F1F5F9',
    color: '#0F172A',
    fontSize: 13,
    fontWeight: '600',
    paddingHorizontal: 4,
    borderRadius: 4,
  },
  listWrap: {
    gap: 5,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
  },
  listMarker: {
    fontSize: 14,
    fontWeight: '700',
    color: '#16A34A',
    lineHeight: 21,
    minWidth: 15,
  },
  quoteBox: {
    backgroundColor: '#F0FDF4',
    borderLeftWidth: 3,
    borderLeftColor: '#16A34A',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  quoteText: {
    fontSize: 13.5,
    lineHeight: 19,
    color: '#14532D',
  },
  codeBlock: {
    backgroundColor: '#0F172A',
    borderRadius: 10,
    padding: 10,
  },
  codeBlockText: {
    color: '#F8FAFC',
    fontSize: 12.5,
    lineHeight: 18,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: '#CBD5E1',
    marginVertical: 4,
  },
  tableScroll: {
    marginVertical: 2,
  },
  tableBox: {
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: '#F8FAFC',
  },
  tableRow: {
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
  },
  tableHeaderRow: {
    backgroundColor: '#DCFCE7',
  },
  tableCell: {
    minWidth: 82,
    maxWidth: 165,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  tableCellText: {
    fontSize: 12.5,
    color: '#334155',
    lineHeight: 17,
  },
  tableHeaderText: {
    fontWeight: '700',
    color: '#14532D',
  },
});
