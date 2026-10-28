# ADR 0002 — Evolution API version, endpoints and webhook payloads

**Status:** Accepted · **Date:** 2026-10-28 · **Spec refs:** §7, Gate 2.1

## Pinned version

| Item | Value |
|---|---|
| Image | `evoapicloud/evolution-api:v2.3.7` (infra/docker-compose.yml) |
| `GET /` reports | `{"version":"2.3.7","whatsappWebVersion":"2.3000.1052023215"}` |
| Baileys (in image) | `7.0.0-rc.9` |
| Client | `packages/core/src/evolution.ts` (`EvolutionClient` + webhook parsers, tests in `evolution.test.ts`) |

**How we verified it.** We extracted the original TypeScript from the image's source map (`/evolution/dist/main.js.map`, routers, DTOs, JSON schemas and `whatsapp.baileys.service.ts`). We also made live calls against the running container with a throwaway instance `ll_adr_probe`, which was then logged out and deleted. A real webhook delivery was captured on a local listener. Endpoints that need a paired phone could not be called live, because no phone scans the QR in this environment. Those are marked **source**.

Every call needs the header `apikey: <EVOLUTION_GLOBAL_API_KEY>`. A wrong key returns `401` (live). The error body has the shape `{ status, error, response: { message: [...] } }`.

## Endpoints used

| Purpose | Method + path | Body / query | Response (relevant) | Verified |
|---|---|---|---|---|
| Create instance | `POST /instance/create` | `{ instanceName, qrcode: true, integration: "WHATSAPP-BAILEYS" }` | `201 { instance: { instanceName, instanceId, integration, status: "connecting" }, hash: "<instance token>", webhook:{}, settings:{…}, qrcode: { pairingCode: null, code: "2@…", base64: "data:image/png;base64,…", count: 1 } }` | live |
| Get / refresh QR | `GET /instance/connect/{instance}` | — | `{ pairingCode, code, base64, count }` (only `instance` once connected) | live |
| State | `GET /instance/connectionState/{instance}` | — | `{ instance: { instanceName, state: "open"\|"connecting"\|"close" } }`. After a delete it can briefly return the instance with no `state`; the client maps that to `unknown` | live |
| Logout | `DELETE /instance/logout/{instance}` | — | `{ status: "SUCCESS", error: false, response: { message: "Instance logged out" } }` | live |
| Delete | `DELETE /instance/delete/{instance}` | — | `{ status: "SUCCESS", …, message: "Instance deleted" }` | live |
| Set webhook | `POST /webhook/set/{instance}` | **Nested:** `{ webhook: { enabled, url, headers: { "x-ll-secret": "…" }, byEvents: false, base64: false, events: ["QRCODE_UPDATED","CONNECTION_UPDATE","MESSAGES_UPSERT","GROUPS_UPSERT"] } }` | `201 { id, url, headers, enabled, events, webhookByEvents, webhookBase64, instanceId }`. A flat body returns `400 instance requires property "webhook"` | live |
| Read webhook | `GET /webhook/find/{instance}` | — | same as above | live |
| List groups | `GET /group/fetchAllGroups/{instance}?getParticipants=false` | `getParticipants` is **required** (`"true"`/`"false"`) | `[{ id: "…@g.us", subject, subjectOwner, size, creation, owner, desc, announce, restrict, isCommunity, isCommunityAnnounce, pictureUrl }]`. `[]` when not connected | live (empty) + source |
| Participants / admin check | `GET /group/participants/{instance}?groupJid=…@g.us` | `groupJid` must match `^[\d-]+@g.us$` | `{ participants: [{ id (lid or pn JID), lid?, phoneNumber?, admin: "admin"\|"superadmin"\|null, name?, imgUrl? }] }` | source |
| Invite code | `GET /group/inviteCode/{instance}?groupJid=…` | — | `{ inviteUrl: "https://chat.whatsapp.com/<code>", inviteCode }`. **404** "No invite code" when the number is not an admin | source |
| Media download | `POST /chat/getBase64FromMediaMessage/{instance}` | `{ message: { key, message }, convertToMp4: false }` | `{ mediaType, fileName, caption, size, mimetype, base64 }` | source (live call w/o session → `400 Message not found`) |
| Quoted reply | `POST /message/sendText/{instance}` | `{ number: "<groupJid>", text, quoted: { key: { id, remoteJid, fromMe, participant }, message: { … } } }` | the sent message `{ key: { id, remoteJid, fromMe }, message, messageTimestamp, status }` | source |
| Reaction | `POST /message/sendReaction/{instance}` | `{ key: { id, remoteJid, fromMe, participant? }, reaction: "✅" }` (empty string removes it) | sent message | source |

## Webhook payloads

**Envelope.** Captured live from a `qrcode.updated` delivery. Header `x-ll-secret` arrived exactly as configured. The request is `content-type: application/json`, `user-agent: axios/1.13.2`, and is POSTed to the configured URL. Because `byEvents: false`, no `/event-name` suffix is added.

```json
{ "event": "qrcode.updated", "instance": "<name>", "data": { … }, "destination": "<url>",
  "date_time": "2026-10-28T05:00:08.800Z", "sender": "<own wuid, absent before first connect>",
  "server_url": "http://localhost:8080", "apikey": "<instance token>" }
```

**Event names on the wire are lowercase, dotted.** The `Events` enum in `wa.types.ts` defines `qrcode.updated`, `connection.update`, `messages.upsert` and `groups.upsert`. The uppercase form (`MESSAGES_UPSERT`) is only used in the `events` subscription list. `normalizeEventName()` maps both forms.

| Event | `data` |
|---|---|
| `qrcode.updated` (live) | `{ qrcode: { instance, pairingCode, code, base64 } }`. Once the QR limit is reached it is instead `{ message: "QR code limit reached, please login again", statusCode }`, followed by `connection.update` with `state: "refused"` |
| `connection.update` (source) | open: `{ instance, wuid: "9198…@s.whatsapp.net", profileName, profilePictureUrl, state: "open", statusReason }`. close/connecting: `{ instance, state, statusReason }` (logged out = `401`) |
| `messages.upsert` (source) | `{ key: { remoteJid, fromMe, id, participant, participantAlt?, remoteJidAlt?, addressingMode? }, pushName, status, message: { imageMessage: { url, mimetype, caption, fileLength, mediaKey, …, contextInfo: { stanzaId, participant, quotedMessage } } }, contextInfo, messageType: "imageMessage", messageTimestamp: <unix seconds>, instanceId, source }`. Buffers arrive as index-keyed objects (`{ "0": 12, "1": 34 }`) |
| `groups.upsert` (source) | array of group metadata `{ id, subject, participants, … }` |

**Sender phone / `@lid`.** In Baileys 7 a group `key.participant` may be a privacy id (`…@lid`). When the phone JID is known it arrives as `key.participantAlt` (`…@s.whatsapp.net`). `extractImageMessage()` sets `participantPhoneJid` from `participant` if it is a phone JID, otherwise from `participantAlt`, otherwise `null`. It never guesses (§7). For 1:1 chats Evolution rewrites `remoteJid` from `remoteJidAlt`, which we don't use. `pushName` is always kept.

**`base64: true`** would inline media in the webhook as `message.base64`. We keep it **off**. Payloads stay small, and the webhook answers within 300 ms (§7.2), with media fetched in the `ingest-media` job.

## Differences from spec §7 and decisions

1. **Event names.** The spec assumes `MESSAGES_UPSERT` on the wire, but they arrive as `messages.upsert`. The receiver normalizes both.
2. **Webhook body is nested** under `webhook` (see above).
3. **Media download needs the full message, not just the id.** The spec's `getBase64FromMediaMessage` call only works by id when Evolution persists messages. We run with `DATABASE_SAVE_DATA_NEW_MESSAGE=false` (privacy and storage), so an id-only call fails with `Message not found`. **Decision:** the webhook stores the raw `{ key, message }`. `extractImageMessage().raw` is persisted on the capture or in the job payload, and `ingest-media` passes it back.
4. **Quoted replies need the original message for the same reason.** Without `quoted.message`, Evolution quietly sends the text unquoted. "Ask in group" passes the stored raw message.
5. **Admin check.** There is no dedicated "am I admin" endpoint. We call `/group/participants` and compare `id`/`phoneNumber`/`lid` digits against the connection's `wuid` (and own lid if known). Then `inviteCode` is fetched only when the check passes, and a 404 is treated as "not admin".
6. **Envelope `apikey`** carries the per-instance token (`AUTHENTICATION_EXPOSE_IN_FETCH_INSTANCES` defaults to true). It is never used for authentication; our auth is the `x-ll-secret` header (constant-time compare). Consider setting `AUTHENTICATION_EXPOSE_IN_FETCH_INSTANCES=false` in production.
7. `getParticipants` on `fetchAllGroups` is mandatory; omitting it returns 400.

**Re-verify** this ADR whenever the image tag changes. Run `pnpm exec vitest run packages/core/src/evolution.test.ts` and repeat the probe (create → connect → webhook set/find → capture one `qrcode.updated` → logout → delete).

**Not live-verified (needs a paired phone; Gate 2.2/2.3):** `messages.upsert`, `connection.update` with state open, the groups/participants/inviteCode responses on a real session, media download, quoted reply, reaction.
