import { Skill } from '@droidex/icons';

// A skill chip's rose Skill; the label beside it keeps the skill blue.
export function SkillIcon({ className }: { className?: string }) {
  return <Skill className={className} style={{ color: 'var(--skill-mark)' }} />;
}
