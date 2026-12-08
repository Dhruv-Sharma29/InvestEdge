// Instrument search for the transaction form. Signed-in only: it spends the provider's request budget.
import { Router } from 'express'
import { searchInstruments } from '../market.ts'
import { HttpError } from '../http.ts'
import { requireAuth } from './auth.ts'

export const marketRouter = Router()
marketRouter.use(requireAuth)

marketRouter.get('/search', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : ''
  if (!q || q.length > 40) throw new HttpError(400, 'Invalid request', { q: 'Search with 1 to 40 characters' })
  res.json({ results: (await searchInstruments(q)).slice(0, 15) })
})
