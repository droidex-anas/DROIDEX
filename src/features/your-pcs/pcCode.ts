import type { CodeFormat } from '../../components/ui/CodeField';

/** Eight characters, without those that are mistaken for each other, such as 0 and O. */
export const PC_CODE: CodeFormat = {
  label: 'Code from the other PC',
  length: 8,
  clean: (typed) => typed.toUpperCase().replace(/[^2-9A-HJKMNP-TV-Z]/g, ''),
  input: { autoComplete: 'off', autoCapitalize: 'characters', spellCheck: false },
};
