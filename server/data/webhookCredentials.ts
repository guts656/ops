import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { prisma } from '../db/prisma'

export const webhookSources = ['prometheus', 'zabbix', 'grafana', 'auto', 'generic'] as const
export type WebhookSource = typeof webhookSources[number]

function digest(value: string) {
  return createHash('sha256').update(value).digest()
}

function toPublic(row: { id: string; source: string; label: string; expiresAt: Date | null; revokedAt: Date | null; lastUsedAt: Date | null; createdAt: Date }) {
  return { id: row.id, source: row.source, label: row.label, expiresAt: row.expiresAt?.toISOString(), revokedAt: row.revokedAt?.toISOString(), lastUsedAt: row.lastUsedAt?.toISOString(), createdAt: row.createdAt.toISOString() }
}

export async function listWebhookCredentials() {
  return (await prisma.webhookCredential.findMany({ orderBy: { createdAt: 'desc' } })).map(toPublic)
}

export async function createWebhookCredential(source: WebhookSource, label: string, expiresAt?: Date) {
  const token = randomBytes(32).toString('base64url')
  const row = await prisma.webhookCredential.create({ data: { source, label, tokenHash: digest(token).toString('hex'), expiresAt } })
  return { ...toPublic(row), token }
}

export async function revokeWebhookCredential(id: string) {
  const result = await prisma.webhookCredential.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: new Date() } })
  return result.count > 0
}

export async function verifyManagedWebhookToken(source: string, token: string) {
  const provided = digest(token)
  const rows = await prisma.webhookCredential.findMany({ where: { source, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }, select: { id: true, tokenHash: true } })
  const matched = rows.find((row) => /^[a-f0-9]{64}$/i.test(row.tokenHash) && timingSafeEqual(provided, Buffer.from(row.tokenHash, 'hex')))
  if (!matched) return false
  await prisma.webhookCredential.update({ where: { id: matched.id }, data: { lastUsedAt: new Date() } })
  return true
}
