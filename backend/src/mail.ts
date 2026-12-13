// Outgoing email: the verification and password-reset links, nothing else.
// SMTP_URL set: sent through that server, so any provider works (a Gmail app password, Brevo, ...).
// Unset outside production: kept in `outbox` and logged, so local runs and tests need no account.
// Unset in production: mail is off, and the routes that need it answer 503.
import nodemailer from 'nodemailer'
import type { Transporter } from 'nodemailer'
import { log } from './logger.ts'

export interface Mail { to: string; subject: string; text: string }
export const outbox: Mail[] = [] // development and tests only

const production = () => process.env.NODE_ENV === 'production'

// Links go to APP_URL, never to the request's Host header: a forged Host would otherwise send the
// victim a reset link to the attacker's site, carrying a working token.
export const appUrl = () => (process.env.APP_URL || (production() ? '' : `http://localhost:${process.env.PORT || 5055}`)).replace(/\/$/, '')

export const mailEnabled = () => !production() || Boolean(process.env.SMTP_URL && process.env.APP_URL)

let transport: Transporter | undefined
export async function sendMail(m: Mail): Promise<void> {
  if (!process.env.SMTP_URL) {
    if (production()) throw new Error('Email is not set up on this server')
    outbox.push(m)
    if (outbox.length > 50) outbox.shift()
    log('info', 'email (not sent: no SMTP_URL)', { to: m.to, subject: m.subject, text: m.text })
    return
  }
  transport ??= nodemailer.createTransport(process.env.SMTP_URL)
  await transport.sendMail({ from: process.env.MAIL_FROM || 'InvestEdge <no-reply@localhost>', ...m })
}
