import { Schema } from 'effect'

const encodedNonce = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{22}$/u))

export const Challenge = Schema.Struct({
  nonce: encodedNonce,
  address: Schema.String.check(Schema.isMaxLength(256)),
})

export const Proof = Schema.Struct({ signature: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{86}$/u)) })

export const prefacePayload = (input: { readonly installation: string; readonly rendezvous: string; readonly challenge: typeof Challenge.Type }) => ({
  purpose: 'notrecode-lan/1 listener proof',
  installation: input.installation,
  rendezvous: input.rendezvous,
  address: input.challenge.address,
  nonce: input.challenge.nonce,
})
