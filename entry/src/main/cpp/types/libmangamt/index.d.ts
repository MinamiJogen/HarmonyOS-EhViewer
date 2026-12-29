export const translate: (path: string, lines: string[]) => Promise<string[]>;
export const cancel: () => void;
export const completed: () => number;
