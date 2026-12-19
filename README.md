# Job application bot

Compares your resume with job descriptions and, for good matches, writes a tailored resume and cover letter as Word files. It never submits an application; you review the files and apply yourself.

## Who it suits

It is built for software jobs in India. Searches only cover India.

Other roles, such as accountant or nurse, work too, with some limits:

- The quick skill match only knows technology names, so many jobs show "0 of 0 skills" and the order is less useful.
- Most of the company job boards belong to tech companies, so add the free Adzuna key (step 5).
- Always type a role when you search.

## Setup

You don't need to read or change any code. You need a terminal, such as Command Prompt on Windows or Terminal on a Mac.

No keys, resume or results come with this project. Everyone uses their own.

1. **Install [Node.js](https://nodejs.org)**, version 22 or newer. Then open a new terminal.

2. **Download the project.** Choose **Code > Download ZIP** at the top of the GitHub page and unzip it. Or, if you have [Git](https://git-scm.com):

   ```
   git clone https://github.com/SathyaBalaraman/Job-App-Bot.git
   ```

3. **Install it.** In the terminal, go to the project folder, the one that contains `package.json`, and run:

   ```
   npm install
   ```

   If PowerShell says that running scripts is disabled, use Command Prompt instead.

4. **Add your Gemini key.** Get a free key from [Google AI Studio](https://aistudio.google.com/apikey). Make a copy of `.env.example` named `.env` and open it:

   | Windows (Command Prompt) | Mac |
   |---|---|
   | `copy .env.example .env` | `cp .env.example .env` |
   | `notepad .env` | `open -e .env` |

   Fill in these two lines and save. The model shown works at the time of writing; AI Studio lists the current ones.

   ```
   GEMINI_API_KEY=your-key
   GEMINI_MODEL=gemini-3.5-flash-lite
   ```

   Your key is private. Never share or commit `.env`.

5. **Optional: find many more jobs.** Company job boards are searched without a key. For the rest, register at <https://developer.adzuna.com> and fill in `ADZUNA_APP_ID` and `ADZUNA_APP_KEY` in `.env`.

6. **Add your resume.** Save it as a Word file named `resume.docx` in the project folder. Keep your contact details in the main page, because Word headers, footers and text boxes may not be read.

7. **Start it:**

   ```
   npx tsx index.ts web
   ```

   Open the address it prints in your browser. Keep the terminal open while you use it, and press Ctrl+C to stop. Next time, only this step is needed.

Optional: to keep working when Gemini is overloaded or out of quota, install [Ollama](https://ollama.com), run `ollama pull qwen3:8b`, and add `OLLAMA_MODEL=qwen3:8b` to `.env`. With no Gemini key, the bot uses Ollama only.

## Dashboard

Search, choose jobs, read reports, download documents and track your applications. It only listens on your own computer. The terminal commands below use the same lists, but don't run one while the dashboard is working on a job.

![Found jobs, ranked by matching skills](docs/found-jobs.png)

![Applications with their scores and statuses](docs/applications.png)

The screenshots use made-up data.

## Terminal commands

Most of what the dashboard does can also be done with commands. To try the bot with a made-up job:

```
npx tsx index.ts files docs/sample-job.txt
```

All commands:

```
npx tsx index.ts files                 # job.txt and every .txt file in jobs/
npx tsx index.ts files jobs/acme.txt   # one file
npx tsx index.ts url https://...       # a job page
npx tsx index.ts search                # asks for role, location and skills (India); all optional
npx tsx index.ts companies             # companies whose job boards are searched
npx tsx index.ts companies add https://jobs.lever.co/acme
npx tsx index.ts inbox                 # found jobs still waiting, best match first
npx tsx index.ts pick i3 i5            # write documents for the jobs you choose
npx tsx index.ts list                  # everything processed so far
npx tsx index.ts mark 3 applied        # update a job's status (add a date if it was not today)
npx tsx index.ts followups             # applications with no reply, and a message to send
npx tsx index.ts followups done 3      # you sent a follow-up
```

Options: `--limit 3` (with search: process the best 3 without asking), `--all` (with inbox: show hidden jobs too), `--min-score 70`, `--force` (process finished, closed or low-scoring jobs anyway). Search questions can be answered up front with `--role`, `--location` and `--skills "dart, react"`.

Each job gets a folder in `output/` with `report.md`, `job.txt`, and, when the score is 60% or more, `resume.docx` and `cover-letter.docx`.

## Good to know

- **Score:** the share of requirements your resume covers. Mandatory ones count three times as much as preferred ones. Too few years of experience limits the score: 2 years for a job that requires 4 gives at most 50%.
- **Checks before AI:** plain code removes duplicates, hides closed jobs and jobs asking for far more years than you have, and ranks the rest by matching skills. Years come from your resume ("2+ years of experience") or `YEARS_EXPERIENCE` in `.env`. The ranking is only a rough guide.
- **Closing dates:** shown when the job states one. Closed jobs get a report but no documents.
- **Invented facts:** skills not found in your resume are removed. Changed names, dates and numbers are listed under "Check before sending" in the report. Other wording is not checked, so read both documents before sending.
- **Follow-ups:** an application with no reply is shown 7 days after you applied, and once more 7 days after you follow up. The suggested message is a plain template, written without AI. The bot never sends it.
- **Ollama backup:** used only after four failed Gemini attempts, then for the rest of that run. It is slower and a small model makes more mistakes, so read its documents more carefully. The report says which model wrote them.
- **Links:** sites that need a login, such as LinkedIn, often can't be read. Paste the text into a file instead.
- **Company job boards:** search also reads the public Greenhouse and Lever boards of the companies in `companies.json`, for jobs in India. These have full descriptions and lead straight to the employer. Companies you add are saved in `output/`, outside git.
- **Applying on the company's site:** jobs from company boards open on the employer's own page. Adzuna doesn't share the employer's link, so for its jobs the dashboard offers the company's careers page when it is in `companies.json`, or else a Google search for the job.
- **Adzuna:** it shortens descriptions. The bot tries to read the full page, and the report says when it could not.
- **Privacy:** your resume text is sent to the Gemini API, unless Ollama answers, which runs on your own computer. On Gemini's free plan, Google may use what you send to improve its products. Searches send only the role, location and skills, or skill names from your resume when you leave role and skills empty. Git ignores `.env`, `output/`, `job.txt`, `jobs/` and all Word and PDF files, so `git add .` does not publish them.

## Credits

Inspired by [career-ops](https://github.com/career-ops-hq/career-ops), a much larger project. The code here is separate. Built with help from Claude.

## Checks

`npm test` and `npm run typecheck`.

## License

[MIT](LICENSE)
