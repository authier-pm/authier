import browser from 'webextension-polyfill'
import {
  createGeneratedPasswordHistoryEntry,
  getGeneratedPasswordHistory
} from '../util/generatedPasswordHistory'
import { handleGeneratedPasswordHistoryMessage } from './generatedPasswordHistory'

const contentSender: browser.Runtime.MessageSender = {
  id: browser.runtime.id,
  url: 'https://app.example.com/',
  tab: {
    id: 17,
    url: 'https://app.example.com/signup',
    index: 0,
    windowId: 1,
    active: true,
    highlighted: true,
    pinned: false,
    incognito: false
  },
  frameId: 0
}
const append = (pageUrl: string, sender = contentSender) =>
  handleGeneratedPasswordHistoryMessage(
    {
      kind: 'appendGeneratedPasswordHistory',
      entry: createGeneratedPasswordHistoryEntry({
        pageUrl,
        password: 'generated-password'
      })
    },
    sender
  )
let stored: Record<string, unknown>

beforeEach(() => {
  stored = {}
  vi.mocked(browser.storage.session.get).mockImplementation(async () => ({
    ...stored
  }))
  vi.mocked(browser.storage.session.set).mockImplementation(async (items) => {
    Object.assign(stored, items)
  })
})

it('stores passwords generated before and after a single-page app changes its route', async () => {
  // sender.url keeps the URL the document was loaded with.
  expect(await append('https://app.example.com/')).toBe(true)
  expect(await append('https://app.example.com/signup')).toBe(true)
  const history = await getGeneratedPasswordHistory()
  expect(history.map(({ pageUrl }) => pageUrl).sort()).toEqual([
    'https://app.example.com/',
    'https://app.example.com/signup'
  ])
})

it.each([
  { pageUrl: 'https://another.example.com/signup' },
  { pageUrl: 'http://app.example.com/signup' },
  { pageUrl: 'not a url' },
  {
    pageUrl: 'https://app.example.com/',
    sender: { ...contentSender, id: 'another-extension' }
  },
  {
    pageUrl: 'https://frame.example.net/',
    sender: { ...contentSender, frameId: 3, url: 'https://frame.example.net/' }
  }
])('ignores entries the sender may not report: %j', ({ pageUrl, sender }) => {
  expect(append(pageUrl, sender)).toBeUndefined()
  expect(stored).toEqual({})
})
