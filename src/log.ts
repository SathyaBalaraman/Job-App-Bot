let output: (text: string) => void = (text) => console.log(text);

/** Progress for the user: the terminal, or the dashboard's activity panel. */
export const say = (text: string): void => output(text);

export function sendProgressTo(target: (text: string) => void): void {
  output = target;
}
