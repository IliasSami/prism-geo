/** There is no browser on Cloudflare: engines are asked through keys and data providers only. */
const none = async (): Promise<never> => {
  throw new Error("There is no browser on Cloudflare. Use a key or a data provider for this engine.");
};
export const chromium = { launch: none, launchPersistentContext: none, executablePath: () => "" };
export const request = { newContext: none };
export default { chromium, request };
