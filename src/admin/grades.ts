/** Five levels make a grade: levels 1-4 are grade 1, 5-9 are grade 2 and so on, the last level 100 is grade 21 alone. */
const STEP = 5, MAX_LEVEL = 100;
export const LAST_GRADE = MAX_LEVEL / STEP + 1;
export const gradeOf = (level: number) => Math.floor(level / STEP) + 1;
export const gradeLevels = (from: number, to = from) => ({ min: Math.max(1, (from - 1) * STEP), max: Math.min(MAX_LEVEL, to * STEP - 1) });
export const span = (min: number, max: number) => min === max ? String(min) : `${min}–${max}`;
