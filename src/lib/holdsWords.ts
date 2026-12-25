/** Whether something is written in this field. */
export function holdsWords(field: EventTarget | null): boolean {
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)
    return field.value !== '';
  // The composers draw their placeholder inside the field.
  return (
    field instanceof HTMLElement &&
    field.isContentEditable &&
    field.innerText.trim() !== '' &&
    !field.querySelector('.cm-placeholder')
  );
}
