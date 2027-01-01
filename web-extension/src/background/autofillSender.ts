import browser from 'webextension-polyfill'
import { getDomainNameAndTldFromUrl } from '@shared/urlUtils'

/**
 * Keys tab-scoped navigation state (such as a pending save/update prompt) so it
 * survives full-page reloads and same-site HTTPS subdomain redirects without
 * ever crossing tabs, sites, private-suffix tenants, or HTTPS->HTTP downgrades.
 */
export const getNavigationStateKey = (
  tabId: number,
  url: string
): string | null => {
  if (!URL.canParse(url)) return null
  const parsed = new URL(url)
  if (!['https:', 'http:'].includes(parsed.protocol)) return null

  if (parsed.protocol === 'https:') {
    const domain = getDomainNameAndTldFromUrl(parsed.href)
    if (domain) {
      return `${tabId}:https:${domain}`
    }
  }

  return `${tabId}:${parsed.origin}`
}

/** Only a real, same-origin document may receive the tab's autofill state. */
export const getAutofillSender = (
  sender?: browser.Runtime.MessageSender,
  documentUrl?: string
) => {
  if (
    sender?.id !== browser.runtime.id ||
    sender?.tab?.id === undefined ||
    sender.frameId === undefined ||
    !Number.isInteger(sender.frameId) ||
    sender.frameId < 0 ||
    !sender.url ||
    !sender.tab.url ||
    !URL.canParse(sender.url) ||
    !URL.canParse(sender.tab.url)
  )
    return null

  const frame = new URL(sender.url)
  const top = new URL(sender.tab.url)
  if (
    !['https:', 'http:'].includes(frame.protocol) ||
    frame.origin !== top.origin ||
    ('origin' in sender &&
      sender.origin !== undefined &&
      sender.origin !== frame.origin)
  )
    return null

  // A port keeps its connection-time URL during same-document SPA navigation.
  // A page may update its path, but it may never override its browser-known origin.
  if (documentUrl !== undefined && !URL.canParse(documentUrl)) return null
  const current = documentUrl === undefined ? frame : new URL(documentUrl)
  if (current.origin !== frame.origin) return null

  const navigationKey = getNavigationStateKey(sender.tab.id, frame.href)
  if (!navigationKey) return null

  return {
    tabId: sender.tab.id,
    frameId: sender.frameId,
    isTopFrame: sender.frameId === 0,
    url: current.href,
    documentId: sender.documentId,
    // Keys per-document state. Firefox has no documentId, so the origin keeps
    // it from following the tab elsewhere.
    key: `${sender.tab.id}:${sender.documentId ?? sender.frameId}:${frame.origin}`,
    // Keys top-level navigation-surviving state across same-tab site reloads.
    navigationKey
  }
}

/** Traffic to these hosts never leaves this machine. */
const isLocalHost = (hostname: string) =>
  hostname === 'localhost' || hostname === '127.0.0.1'

/**
 * https, or plain http from this machine (local development).
 * Anyone on the network can serve or rewrite any other plain-http page and
 * read what is typed into it.
 */
export const isSecureContextUrl = (url: string) => {
  if (!URL.canParse(url)) return false

  const { protocol, hostname } = new URL(url)
  return (
    protocol === 'https:' || (protocol === 'http:' && isLocalHost(hostname))
  )
}

export const isExtensionPageSender = (sender?: browser.Runtime.MessageSender) =>
  sender?.id === browser.runtime.id &&
  sender.url?.startsWith(browser.runtime.getURL('')) === true
