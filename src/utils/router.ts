import { useEffect, useState } from 'react';

export type View =
  | 'dashboard'
  | 'chat'
  | 'documents'
  | 'library'
  | 'history'
  | 'profile'
  | 'admin'
  | 'admin-users'
  | 'admin-documents'
  | 'admin-activity';

export const ADMIN_VIEWS: View[] = ['admin', 'admin-users', 'admin-documents', 'admin-activity'];
export interface Route {
  view: View;
  docId?: string;
  chatId?: string;
}

const VIEWS: View[] = ['dashboard', 'chat', 'documents', 'library', 'history', 'profile', ...ADMIN_VIEWS];

function parse(hash: string): Route {
  const [, view, id, chatId] = hash.replace(/^#/, '').split('/');
  if (!VIEWS.includes(view as View)) return { view: 'dashboard' };
  return {
    view: view as View,
    docId: view === 'chat' && id ? decodeURIComponent(id) : undefined,
    chatId: view === 'chat' && chatId ? decodeURIComponent(chatId) : undefined,
  };
}

export function routeHref(route: Route): string {
  const docPart = route.docId ? `/${encodeURIComponent(route.docId)}` : '';
  const chatPart = route.docId && route.chatId ? `/${encodeURIComponent(route.chatId)}` : '';
  return `#/${route.view}${docPart}${chatPart}`;
}

/** Minimal hash router: the URL reflects the current page, so refresh / back / forward work. */
export function useHashRoute(): [Route, (r: Route) => void] {
  const [route, setRoute] = useState<Route>(() => parse(window.location.hash));

  useEffect(() => {
    const onChange = () => setRoute(parse(window.location.hash));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);

  const navigate = (r: Route) => {
    const href = routeHref(r);
    if (window.location.hash !== href) window.location.hash = href;
    else setRoute(r);
  };

  return [route, navigate];
}
