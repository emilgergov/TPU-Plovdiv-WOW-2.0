#!/usr/bin/env python3
"""Offline release gate for the KT134 + KT125 candidate, NEVER deploys."""
import pathlib,sys
a=pathlib.Path(sys.argv[1]).read_text(encoding="utf-8")
b=pathlib.Path(sys.argv[2]).read_text(encoding="utf-8")
checks={
 "Stage5 before Word persistence":a.index("const output = await coordinator.prepareDraft(")<a.index("const storedArtifact = await wordRegistryStore("),
 "Ready requires verified Word persistence":'if (storedArtifact?.stored !== true) err3("KT134_WORD_REGISTRY_NOT_VERIFIED")' in a,
 "Signed Word uses exact case revision":'caseRevision: output.revision' in a,
 "KT134 uses configured KT125 classic origin":'wordRegistryStore: createKt134WordRegistryBridge({nativeFetch,kt125Origin:classicOrigin}).store' in a,
 "KT125 auto-version support":'const autoVersion = documentVersion === "auto"' in b,
 "KT125 receipt bound to newly generated id":'WHERE artifact_id=? AND case_id=? AND case_revision=? AND sha256=?' in b,
 "KT125 POST Origin check":'request.headers.get("Origin") !== config.origin' in b,
 "KT125 revision guard":'if (context.revision !== revision) return { status: 409 }' in b,
 "Readback verifies file and latest case revision":'KT125_ARTIFACT_READBACK_MISMATCH' in a and 'KT134_DRAFT_STALE_AFTER_CASE_UPDATE' in a
}
for name,passed in checks.items():print(("PASS" if passed else "FAIL"),name)
if not all(checks.values()):sys.exit(1)
print("STATIC CONTRACT PASS. NOT A LIVE TEST. DO NOT DEPLOY UNTIL KT125 IS ISOLATED FROM THE PRODUCTION D1 AND REAL D1/ACL/DOCX TEST PASSES.")
