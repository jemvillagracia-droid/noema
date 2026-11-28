export type BlockKind = 'heading' | 'para' | 'list' | 'table' | 'caption';

export interface Block {
  kind: BlockKind;
  text: string;
  level?: number; // heading level when known (1 = chapter)
  page: number | null;
  items?: string[]; // list items
  rows?: string[][]; // table rows
  emphasis?: string[]; // bold / italic phrases inside the block
  fontSize?: number;
  ordered?: boolean;
  source?: 'style' | 'font' | 'outline' | 'slide-title' | 'markdown' | 'heuristic';
}

export interface OutlineEntry {
  title: string;
  page: number | null;
  level: number;
}

export interface ExtractResult {
  meta: { title?: string; author?: string; year?: string; publisher?: string };
  blocks: Block[];
  pageCount: number | null;
  pagesWithText: number;
  pageSource: 'pdf' | 'slides' | 'rendered-breaks' | 'manual-breaks' | 'none';
  pageLabels?: string[];
  ocrPages: number;
  outline?: OutlineEntry[];
  /** slide decks: explicit sections */
  sections?: { title: string; firstPage: number }[];
  warnings: string[];
}

export type ProgressFn = (fraction: number, code: string, message: string) => void;
