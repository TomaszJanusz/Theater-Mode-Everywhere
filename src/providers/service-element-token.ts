const tokens = new WeakMap<Element, number>();
let serial = 0;

/** One counter per document: the runtime owns it and lends it to provider scripts, which must never bundle a copy. */
export function serviceElementToken(element: Element): number {
  let token = tokens.get(element);
  if (token === undefined) { token = ++serial; tokens.set(element, token); }
  return token;
}
