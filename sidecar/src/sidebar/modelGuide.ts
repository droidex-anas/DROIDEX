/** What an agent weighs when it picks a model for a task. docs/model-guide.md has the numbers and sources; change both together. */
export const MODEL_GUIDE = `Advice for picking a model and effort, not rules. Weigh quality, price and time for the task in front of you. What the user asked for comes first. Checked 2026-12-31.

Effort:
- low: small, clear work that a test or a quick look checks. Too thin for the only review.
- medium: where most work starts, and usually the best value.
- high: reviews that matter, bugs with no clear cause, changes across many files, or a medium try that failed. Often 1.3 to 2 times the price of medium.
- xhigh: a miss would be expensive, as in security or a wide bug hunt. Slower, with more false alarms.
- max: rarely worth it. It can cost 5 to 10 times more for the same score, or a lower one.
When a check is cheap, start lower and go up only if it fails. A better model at low or medium often beats a weaker one at max.

Models, with the usual effort:
- Opus 5.6, medium: the best builder for its price, nearly as good at low. High for design and important reviews.
- Sonnet 5.6, medium: cheaper everyday work and writing. High for reviews, where it is the best value.
- Haiku 5.5, medium: small quick jobs. Weak at hard code and bugs.
- Fable 5.2, medium: builds well, but Opus 5.6 does the same for a fifth of the price.
- GPT-6.3 Astra, medium: precise. High for bug hunts and hard debugging. Weak at low.
- GPT-6.2 Sol, medium: cheap building. High for reviews. Xhigh adds little to the price.
- GPT-6.1 Terra, medium: very cheap small tasks and checking web apps.
- Gemini 4 Neon, medium: strong but expensive building. High for reviews, with few false alarms, and bug hunts.
- Gemini 4 Carbon, medium: slow and expensive; low costs more than medium.
- Gemini Helium, high: fast. Xhigh for research, at nearly the same price.
- Kimi K3.1 Pro, high: cheap data questions, and careful reviews that find less.
- DeepSeek V4.1 Flash, high: very cheap building. Low is enough for bug hunts.`;
