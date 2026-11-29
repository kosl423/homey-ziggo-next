# GitHub publication update — November 29, 2026

The GitHub v0.0.30 prerelease includes the corrected pairing implementation and the Return to live TV action. The owner's November 28 in-place upgrade and supervised Netflix/Prime Video tests passed on one Next Mini. See [current release notes](RELEASE-0.0.30.txt) for scope and open tests. This GitHub publication does not upload or submit an App Store build, change an existing review or establish current Athom approval. The preparation record below is historical and describes its own date.

# Local release preparation — v0.0.29

Prepared November 15, 2026 from the reviewed local pairing correction on v0.0.28. Not installed, uploaded, submitted, certified or published. No Homey/Flow/device actions; no change to the existing App Store/GitHub release.

## Implemented locally

Single custom pairing route; safe distinct EN/NL step/error text; English fallback; accurate privacy-preserving stage diagnostics; valid device identity and name handling; duplicate/concurrent guards and finish-only retry. No authentication, MQTT, watchdog, Power-controller, Repair or dependency update. Version fields/startup labels and release documentation identify0.0.29.

## Validation

The inherited correction passed283 offline tests (233baseline+50pairing). This preparation reruns the suite and local debug/publish-level source/build validation; consult its report before claiming a new pass. Frozen v0.0.28 candidate/package, published checkout and original correction source remain preserved. Technical validation is not certification.

## Still open

- Real Homey13.5.4 mobile/web pairing/creation/finish test, including error messages and progress events. Wesley's reported problem is not yet confirmed solved.
- A host-create promise may remain pending; inspect existing devices before any retry. No blind timer-based create retry is permitted.
- Full bilingual mobile/web/Repair/error-path and explicit network-outage checks.
- Regular-Next v0.0.29 field behavior, reliable startup channel selection and direct CLI-to-Store preservation. This change does not modify channel logic or fix Fred's report.
- Separate version/distribution approval before any installation, upload, certification or publication. Preserve automatic Live publication restrictions.
- Existing third-party-image/brand provenance and outstanding development-tool advisories remain applicable. No new registry audit or rights approval is claimed by this local preparation.

Historical v0.0.28 observations remain in its release records; they must not be presented as v0.0.29 field evidence. No private logs/account data or full Flow exports belong in a future public release.
