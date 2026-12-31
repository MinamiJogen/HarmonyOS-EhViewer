export const translate: (path: string, lines: string[], previous?: string[]) => Promise<string[]>;
export const cancel: () => void;
export const completed: () => number;
