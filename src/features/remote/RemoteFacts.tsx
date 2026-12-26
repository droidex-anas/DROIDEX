import { Bell, Phone, ShieldCheck } from '@droidex/icons';

const FACTS = [
  {
    icon: Phone,
    title: 'Nothing to install',
    detail: 'Open it in any browser, or keep it on your Home Screen.',
  },
  {
    icon: Bell,
    title: 'Know when you’re needed',
    detail: 'Your phone hears about finished work and questions.',
  },
  {
    icon: ShieldCheck,
    title: 'Only the devices you allow',
    detail: 'A code, your approval, and encryption from end to end.',
  },
];

/** What Remote is, for someone who has not set it up. */
export function RemoteFacts() {
  return (
    <ul className="flex flex-col gap-4">
      {FACTS.map(({ icon: Icon, title, detail }) => (
        <li key={title} className="flex gap-3">
          <Icon className="mt-0.5 size-icon-md shrink-0 text-muted" aria-hidden="true" />
          <div className="min-w-0">
            <p className="text-body-strong text-primary">{title}</p>
            <p className="text-body text-secondary">{detail}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}
