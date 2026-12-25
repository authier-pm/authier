import type browser from 'webextension-polyfill'
import {
  appendGeneratedPasswordHistoryEntry,
  generatedPasswordHistoryEntrySchema
} from '../util/generatedPasswordHistory'
import { getAutofillSender } from './autofillSender'

/** Content scripts cannot access session storage, so they send new entries here. */
export const handleGeneratedPasswordHistoryMessage = (
  message: unknown,
  sender: browser.Runtime.MessageSender
): Promise<true> | undefined => {
  if (
    typeof message !== 'object' ||
    message === null ||
    !('kind' in message) ||
    message.kind !== 'appendGeneratedPasswordHistory' ||
    !('entry' in message)
  )
    return
  const parsed = generatedPasswordHistoryEntrySchema.safeParse(message.entry)
  if (!parsed.success || !getAutofillSender(sender, parsed.data.pageUrl)) return
  return appendGeneratedPasswordHistoryEntry(parsed.data).then(() => true)
}
