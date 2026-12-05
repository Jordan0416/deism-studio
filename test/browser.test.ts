import { describe, expect, it } from 'vitest';
import { displayHost, isWebUrl, resolveAddress } from '../src/shared/browser-url';
import { ValidationError } from '../src/shared/eq';
import { vBounds, vNavigate, vNewTab, vSettingsPatch, vTabAction, vTabId } from '../src/shared/ipc';

describe('address bar resolution', () => {
  it('loads http(s) URLs as-is', () => {
    expect(resolveAddress('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(resolveAddress('  http://example.com  ')).toBe('http://example.com/');
  });

  it('adds https:// to host-like input and http:// to localhost', () => {
    expect(resolveAddress('example.com')).toBe('https://example.com/');
    expect(resolveAddress('sub.example.co.uk/path#x')).toBe('https://sub.example.co.uk/path#x');
    expect(resolveAddress('localhost:3000')).toBe('http://localhost:3000/');
    expect(resolveAddress('127.0.0.1:8080/x')).toBe('http://127.0.0.1:8080/x');
  });

  it('turns other text into a search with the chosen engine', () => {
    expect(resolveAddress('best eq for footsteps')).toBe('https://duckduckgo.com/?q=best%20eq%20for%20footsteps');
    expect(resolveAddress('hello', 'google')).toBe('https://www.google.com/search?q=hello');
    expect(resolveAddress('a&b=c', 'bing')).toBe('https://www.bing.com/search?q=a%26b%3Dc');
  });

  it.each([
    'file:///C:/Windows/win.ini',
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'chrome://settings',
    'devtools://devtools',
    'about:blank',
    'ftp://example.com',
    'vbscript:msgbox',
  ])('refuses %s', (input) => {
    expect(resolveAddress(input)).toBeNull();
  });

  it('refuses empty and overlong input', () => {
    expect(resolveAddress('   ')).toBeNull();
    expect(resolveAddress('a'.repeat(3000))).toBeNull();
  });

  it('isWebUrl only accepts absolute http(s) URLs', () => {
    expect(isWebUrl('https://a.b')).toBe(true);
    expect(isWebUrl('file:///c:/x')).toBe(false);
    expect(isWebUrl('example.com')).toBe(false);
  });

  it('shows a short host for tabs', () => {
    expect(displayHost('https://www.example.com/x')).toBe('example.com');
    expect(displayHost('not a url')).toBe('not a url');
  });
});

describe('browser IPC validation', () => {
  const bad = (fn: (v: unknown) => unknown, v: unknown) => expect(() => fn(v)).toThrow(ValidationError);
  it('validates tab ids', () => {
    expect(vTabId(3)).toBe(3);
    bad(vTabId, 0);
    bad(vTabId, 1.5);
    bad(vTabId, '1');
  });
  it('validates navigation and new-tab requests', () => {
    expect(vNavigate({ id: 1, input: 'example.com' })).toEqual({ id: 1, input: 'example.com' });
    bad(vNavigate, { id: 1, input: 'x'.repeat(5000) });
    bad(vNavigate, { id: 1, input: 'a', extra: true });
    expect(vNewTab(undefined)).toEqual({ input: null });
    expect(vNewTab({ input: 'x' })).toEqual({ input: 'x' });
    bad(vNewTab, { input: 5 });
  });
  it('validates tab actions', () => {
    expect(vTabAction({ id: 2, action: 'reload' })).toEqual({ id: 2, action: 'reload' });
    bad(vTabAction, { id: 2, action: 'executeJavaScript' });
  });
  it('clamps bounds and rejects non-numbers', () => {
    expect(vBounds({ x: -5, y: 10.6, width: 99999, height: 300, visible: true })).toEqual({ x: 0, y: 11, width: 20000, height: 300, visible: true });
    bad(vBounds, { x: 'a', y: 0, width: 0, height: 0, visible: true });
    bad(vBounds, { x: 0, y: 0, width: 0, height: 0, visible: 'yes' });
  });
});

describe('enum settings', () => {
  it('accepts known accents, search engines and toggles', () => {
    expect(vSettingsPatch({ accent: 'mint', searchEngine: 'brave', globalHotkeys: true, closeToTray: false })).toEqual({
      accent: 'mint',
      searchEngine: 'brave',
      globalHotkeys: true,
      closeToTray: false,
    });
  });
  it('rejects unknown values', () => {
    expect(() => vSettingsPatch({ accent: 'red' })).toThrow(ValidationError);
    expect(() => vSettingsPatch({ searchEngine: 'https://evil.example/?q=' })).toThrow(ValidationError);
  });
});
