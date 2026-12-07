# @tenzro/keys

Derives a Tenzro account's ML-DSA-65 and SLH-DSA-SHAKE-192s keys from one WebAuthn PRF output, exactly as the Tenzro node's enrolment page and `tenzro-device-key` do (HKDF-SHA-256 per key kind and label, FIPS 204 and FIPS 205 key generation from the seeds). Nothing is stored: a key exists for one signature and is zero-filled after it.

- `prfSalt(label)`: the `prf.eval.first` input for a label.
- `accountLabel(index)`: label of account `index` (0 is `tenzro/account/owner`).
- `deriveAccountKeys(prf, label)`: both key pairs.
- `evaluatePrf(credentials, opts)`: one WebAuthn ceremony that returns the PRF output.
- `PrfAccountSigner`: an SDK `AccountSigner` whose key is re-derived by a passkey ceremony per signature.

`vector.json` is the test vector shared with the Tenzro node (asserted there by a Rust test).
