const WEB_KEY = 'nq-web-search';

/** Whether answers should include live web search (on by default). */
export function getWebSearch(): boolean {
  return localStorage.getItem(WEB_KEY) !== 'off';
}

export function setWebSearch(on: boolean) {
  localStorage.setItem(WEB_KEY, on ? 'on' : 'off');
}
