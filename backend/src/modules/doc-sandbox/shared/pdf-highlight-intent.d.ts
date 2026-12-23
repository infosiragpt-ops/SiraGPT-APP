export type HighlightSelection = {
  kind: 'pdf_highlight';
  scope: { page?: number | 'last'; occurrence?: number | 'last'; every: boolean };
  color: 'amber' | 'mint' | 'blue';
  needle: string;
  comment: string;
};
export type HighlightIntent = HighlightSelection | { kind: 'highlight_clarify' };
export function parseHighlightRequest(request: string): HighlightIntent | null;
