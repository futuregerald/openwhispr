export function nextEditorEmission(state: {
  markdown: string;
  baseline: string;
  loaded: string;
  lastEmitted: string;
}): { emit: boolean; value: string };
