# Job application bot

Compares your resume with job descriptions and, for good matches, writes a tailored resume and cover letter as Word files. It never submits an application; you review the files and apply yourself.

## Setup

No keys, resume or results come with this project. Everyone who clones or forks it uses their own API keys, their own Ollama and their own resume. Never commit `.env`.

1. Run `npm install`.
2. Copy `.env.example` to `.env` and fill in `GEMINI_API_KEY` and `GEMINI_MODEL`.
3. Save your resume as `resume.docx` in this folder. Keep contact details in the main page, because Word headers, footers and text boxes may not be read.
4. For automatic search, register at <https://developer.adzuna.com> and add `ADZUNA_APP_ID` and `ADZUNA_APP_KEY` to `.env`.

5. Optional: to keep working when Gemini is overloaded or out of quota, install [Ollama](https://ollama.com), run `ollama pull qwen3:8b`, and add `OLLAMA_MODEL=qwen3:8b` to `.env`. With no Gemini key, the bot uses Ollama only.

## Use

```
npx tsx index.ts files                 # job.txt and every .txt file in jobs/
npx tsx index.ts files jobs/acme.txt   # one file
npx tsx index.ts url https://...       # a job page
npx tsx index.ts search                # asks for role, location and skills (India)
npx tsx index.ts list                  # everything processed so far
npx tsx index.ts mark 3 applied        # update a job's status
```

Options: `--limit 10`, `--min-score 70`, `--force` (redo a job and write documents whatever the score). Search questions can be answered up front with `--role`, `--location` and `--skills "dart, react"`.

Each job gets a folder in `output/` with `report.md`, `job.txt`, and, when the score is 60% or more, `resume.docx` and `cover-letter.docx`.

## Good to know

- **Score:** the share of requirements your resume covers. Mandatory ones count three times as much as preferred ones.
- **Invented facts:** skills not found in your resume are removed. Changed names, dates and numbers are listed under "Check before sending" in the report. Other wording is not checked, so read both documents before sending.
- **Ollama backup:** used only after four failed Gemini attempts, then for the rest of that run. It is slower and a small model makes more mistakes, so read its documents more carefully. The report says which model wrote them.
- **Links:** sites that need a login, such as LinkedIn, often can't be read. Paste the text into a file instead.
- **Search:** Adzuna shortens descriptions. The bot tries to read the full page, and the report says when it could not.
- **Privacy:** your resume text is sent to the Gemini API, unless Ollama answers, which runs on your own computer. `resume.docx`, `output/` and `.env` are kept out of git.

## Checks

`npm test` and `npm run typecheck`.
