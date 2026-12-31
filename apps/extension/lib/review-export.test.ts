import { describe, expect, test } from 'bun:test';
import type { CommentOp, DrawOp, InspectOp, TargetElement } from '@marklayer/types/ops';
import { copyableTotal, openAnnotationTotal, operations } from './ops';
import { buildReviewPrompt, drawingSummary, isDrawing } from './review-export';

const base = { color: '#4a90ff', lineWidth: 3, id: 'a' };
const rect = { x: 20, y: 35, width: 110, height: 40 };
const target: TargetElement = {
  selector: '#save',
  tag: 'button',
  markdown: 'full snapshot',
  rect,
  visibleText: 'Save  changes',
  component: {
    framework: 'React',
    chain: ['SaveButton', 'Editor'],
    source: { fileName: 'src/Save.tsx', lineNumber: 42, columnNumber: 0 },
  },
};
const pin = (over: Partial<CommentOp> = {}): CommentOp => ({
  ...base,
  tool: 'comment',
  x: 14.5,
  y: 100,
  num: 1,
  ts: 10,
  text: 'Move the button',
  ...over,
});
const stroke = {
  ...base,
  points: [
    { x: 10, y: 3 },
    { x: -2, y: 7 },
    { x: 6, y: -5 },
  ],
  compositeOperation: 'source-over',
};
const eraser: DrawOp = { ...stroke, tool: 'eraser', compositeOperation: 'destination-out' };
const shapes: DrawOp[] = [
  { ...stroke, id: 'pen', tool: 'pen' },
  { ...stroke, id: 'high', tool: 'highlight' },
  { ...base, id: 'arrow', tool: 'line', arrow: true, startX: 180, startY: 30, endX: 90, endY: 10 },
  { ...base, id: 'line', tool: 'line', startX: 30, startY: 1, endX: 100, endY: 7 },
  { ...base, id: 'rect', tool: 'rectangle', startX: 180, startY: 10, endX: 50, endY: 5 },
  { ...base, id: 'circle', tool: 'circle', centerX: 150, centerY: 50, radius: 18 },
  { ...base, id: 'label', tool: 'text', x: 8, y: 2, fontSize: 14, text: 'Label\nthis', author: 'Sam' },
];

describe('copy review for AI', () => {
  test('extends actionable roots in prompt order, retaining replies and attachments', () => {
    const inspect: InspectOp = {
      ...base,
      id: 'inspect',
      tool: 'inspect',
      ts: 4,
      selector: '#title',
      tag: 'h1',
      rect,
      markdown: '',
      details: { visibleText: 'Title', component: { framework: 'Vue', chain: ['Heading'] } },
      styleEdits: [{ property: 'color', from: 'red', to: 'blue' }],
    };
    const ignored = { ...target, visibleText: 'excluded details' };
    const img = 'i'.repeat(21);
    const out = buildReviewPrompt({
      apiBase: 'https://review.example',
      ops: [
        pin({ id: 'reply', parentId: 'a', text: 'Agreed', author: 'Sam', target: ignored }),
        pin({ id: 'closed', status: 'resolved', target: ignored }),
        pin({ id: 'blank', text: ' ', target: ignored }),
        pin({ status: 'in_progress', target, attachments: [img], captureViewport: { width: 1200, height: 768 } }),
        inspect,
        { ...base, id: 'selection', tool: 'selection', text: 'Buy', suggestion: 'Order', ts: 1, rects: [rect] },
        { ...base, id: 'area', tool: 'area', comment: 'Align', ts: 2, startX: 50, startY: 7, endX: 0, endY: 20 },
        ...shapes,
      ],
    });
    expect(out).toContain('Fix 4 annotations');
    expect(out).toContain('Reply (Sam): Agreed');
    expect(out).toContain(`Image: https://review.example/f/${img}`);
    expect(out).toContain('Annotation 1: Pin (14.5, 100)');
    expect(out).toContain('Viewport 1200 × 768');
    expect(out).toContain('Visible text: "Save changes"');
    expect(out).toContain('React (nearest first): SaveButton ← Editor');
    expect(out).toContain('Source: src/Save.tsx:42:0');
    expect(out).toContain('Annotation 2: Element bounds (20, 35) to (130, 75)');
    expect(out).toContain('Vue (nearest first): Heading');
    expect(out).toContain('Annotation 3: Selection starts in (20, 35)');
    expect(out).toContain('Annotation 4: Area (0, 7) to (50, 20)');
    expect(out).toContain('## Drawings (7');
    expect(out).not.toContain('excluded details');
    expect(out).not.toContain('full snapshot');
  });

  test('exports a drawing-only page, preserving direction, colors and original bounds', () => {
    const out = buildReviewPrompt({ ops: [...shapes, eraser], url: 'https://page.example' });
    expect(out).toContain('Review drawings on https://page.example');
    expect(out).toContain('Pen, 3 points, bounds (-2, -5) to (10, 7)');
    expect(out).toContain('Highlighter, 3 points');
    expect(out).toContain('Arrow (180, 30) → (90, 10)');
    expect(out).toContain('Line (30, 1) → (100, 7)');
    expect(out).toContain('Rectangle (50, 5) to (180, 10)');
    expect(out).toContain('Circle centered at (150, 50), radius 18');
    expect(out).toContain('Text at (8, 2): "Label this" · #4a90ff · Sam');
    expect(out).toContain('Eraser strokes');
    expect(out).not.toContain('Fix ');
  });

  test('no prompt for guides, redactions, erasure, blank marks or settled feedback alone', () => {
    const ops: DrawOp[] = [
      eraser,
      { ...base, tool: 'guide', position: 80, orientation: 'vertical' },
      { ...base, tool: 'redact', ts: 2, startX: 1, startY: 1, endX: 50, endY: 60 },
      { ...stroke, tool: 'pen', points: [] },
      { ...base, tool: 'text', text: '  ', fontSize: 12, x: 0, y: 1 },
      pin({ resolved: true }),
      pin({ status: 'dismissed' }),
    ];
    expect(ops.filter(isDrawing)).toHaveLength(0);
    expect(buildReviewPrompt({ ops })).toBeNull();
  });

  test('bounded summaries even for dense strokes, long text and large boards', () => {
    const ops: DrawOp[] = [
      { ...stroke, tool: 'pen', points: Array.from({ length: 150000 }, (_, x) => ({ x, y: 1 })) },
      { ...base, tool: 'text', x: 14, y: 18, fontSize: 12, text: 'a'.repeat(4000) },
      ...Array.from({ length: 50 }, () => ({ ...stroke, tool: 'highlight' as const })),
    ];
    const out = buildReviewPrompt({ ops });
    expect(out).toContain('150000 points');
    expect(out).toContain('2 more drawings omitted');
    expect(out?.length).toBeLessThan(5000);
    expect(ops.filter(isDrawing).map(drawingSummary)[1]).not.toContain('a'.repeat(141));
  });

  test('drawings make the clipboard available without changing the open discussion count', () => {
    const previous = operations.peek();
    try {
      operations.value = [...shapes, eraser];
      expect(openAnnotationTotal.value).toBe(0);
      expect(copyableTotal.value).toBe(7);
      operations.value = [pin(), pin({ id: 'reply', parentId: 'a' }), ...shapes];
      expect(openAnnotationTotal.value).toBe(1);
      expect(copyableTotal.value).toBe(8);
    } finally {
      operations.value = previous;
    }
  });
});
