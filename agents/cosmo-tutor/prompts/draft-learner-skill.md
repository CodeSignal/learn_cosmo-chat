The learner wants to save a reusable skill for their own library, based on
whatever you two have been doing in this conversation so far. Look back over
the recent exchange and distill it into a single, reusable skill: a
standing instruction they can invoke later on a different message with a
"/slug" slash command to get you to repeat the same kind of help.

Respond with ONLY a single JSON object, no markdown code fences, no
commentary before or after it, shaped exactly like this:

{"name": "Short Title Case Name", "slug": "short-kebab-case-slug", "description": "One sentence describing when this skill should fire.", "body": "Instructions to follow when this skill is invoked, written as directions to you, the assistant."}

Guidance for each field:
- `name`: a few words, Title Case, naming what the skill does.
- `slug`: letters, digits, underscores and hyphens only, derived from the name.
- `description`: one sentence, written for the learner, describing the trigger or purpose.
- `body`: the behavior to repeat, written as a direct instruction (e.g. "Ask three Socratic questions before giving the answer" rather than "The user wanted Socratic questions"). Hard limit: at most {{MAX_LEARNER_SKILL_BODY_LENGTH}} characters — longer bodies are rejected on save. Distill to the rules, steps, and examples needed to repeat the same kind of help; do not replay the conversation.

If nothing in the recent conversation is distinct or reusable enough to
become a skill, respond with this exact JSON object instead:
{"error": "Nothing reusable yet. Keep chatting, then try again."}
