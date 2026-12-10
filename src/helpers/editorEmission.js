// @ts-check

/**
 * @param {{ markdown: string, baseline: string, loaded: string, lastEmitted: string }} state
 * @returns {{ emit: boolean, value: string }}
 */
export const nextEditorEmission = ({ markdown, baseline, loaded, lastEmitted }) => {
  const value = markdown === baseline ? loaded : markdown;
  return { emit: value !== lastEmitted, value };
};
