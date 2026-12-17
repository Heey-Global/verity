# Paired devices and browsers

Settings › Devices & Web Browsers lists every app installation and browser that
holds access to the server. This page describes how an entry comes and goes.

## Pairing the same installation again

Each app installation keeps one random Ed25519 key per server in the device's
Keychain (readable after the first unlock, never included in backups). A browser
keeps one per server origin in the profile's local storage. When a device pairs,
it sends the public key together with a signature over that one pairing
attempt: the server id, the client's random enrollment id and a SHA-256 hash of
the single-use invitation code. A proof that does not verify is ignored: the
invitation still decides whether the device may pair, and it pairs as an entry
of its own. Confirmations of the same installation are serialised, so two
pairings racing each other still end with a single entry.

A new pairing starts out **pending**. Its first authenticated request confirms
it, and in the same database transaction the server deletes the confirmed
entries of the same person that hold the same key, then closes their open
connections. Until that request arrives the earlier entry keeps working, so an
abandoned scan or an app closed halfway through setup never locks a device out.

Entries are never merged by name, label or any other identifier, only by a
proven key. A device that pairs without a proof (an app or browser from before
this feature, or a device that cannot keep its key) is listed as an entry of its
own. A phone restored from another phone's backup is a new installation as well.

Nothing moves from the old entry to the new one. Push registrations belong to
the entry they were made on and are deleted with it; the new entry registers
again. Safe approval devices are registered with the Safe separately and are not
affected by pairing.

## Devices paired before installation keys

An app or browser that already holds a valid credential binds its key to its
own entry once, on the next launch, with a signature over its own device id
(`POST /devices/current/installation-key`). A bound key is never replaced. As
binding proves the key just like pairing does, it also replaces the older
confirmed entries of the same person holding that key, for example the earlier
entry of a device whose pairing proof did not verify. Older servers do not know
the route, and the app asks again after a later launch.

Servers announce support in `GET /pair/identity` (`installationProof: 1`).
Clients send a proof only then, because older servers refuse unknown fields in
a pairing request.

## Pairings that never connect

A pending pairing lapses 24 hours after it was created. The server stops
accepting its credential at that moment and deletes the entry shortly after
(and on its next start). The list shows such entries under **Pending pairing**
with the time left. Only pairings created this way are pending; entries from
before this feature never lapse on their own.

## Unused devices

An entry with documented activity but none for 90 days is marked **Inactive**,
and its last activity is shown. It keeps working until someone removes it. An
entry the server has never seen in use shows **Activity unknown**: either it was
paired before the server recorded activity, or it has not been used since.
Expired browser sessions are not listed.

The Remote Control device limit counts concurrent connections, so listed but
unused entries do not take up a slot.
