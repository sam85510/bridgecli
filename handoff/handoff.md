---
description: Hand this work to another account, Codex or Gemini through BridgeCLI; the conclusion comes back here
argument-hint: "(short topic)"
---
Write a handoff ticket for the work the user wants to take elsewhere.

1. Put together, in under 2000 words: what to do or discuss, the user's own words, what is already decided, related file paths (full paths), and what must not be touched.
2. Save it with:
   ```
   bridgecli-handoff new "<short topic>" <<'EOF'
   ...ticket text...
   EOF
   ```
   (If `bridgecli-handoff` is not on PATH, run it from the BridgeCLI folder: `<BridgeCLI>/bin/bridgecli-handoff`.)
3. Tell the user in one line: open BridgeCLI on the phone or computer → + → Handoff tickets, and pick who takes it.
4. Do not continue this topic until the conclusion comes back. When it arrives, reply with the key points in one or two sentences, then carry on.
