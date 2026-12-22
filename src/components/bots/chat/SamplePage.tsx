// The page the bot browses until its real browser is connected: a small
// sign-up form, drawn to scale with whatever frame holds it.

export interface SamplePageState {
  /** How far along the page is. */
  at: 'loading' | 'form' | 'filled' | 'code' | 'welcome';
  /** The button's bug, which the bot finds and has fixed. */
  fixed: boolean;
}

export function SamplePage({ page }: { page: SamplePageState }) {
  return (
    <svg
      viewBox="0 0 640 400"
      role="img"
      aria-label={`A sign-up page: ${LABEL[page.at]}`}
      className="block h-full w-full select-none"
      fontFamily="var(--ui-font-family)"
    >
      <rect width="640" height="400" fill="var(--bg)" />
      <rect x="28" y="22" width="18" height="18" rx="6" fill="var(--bot-teal)" />
      <text x="54" y="36" fontSize="14" fontWeight="600" fill="var(--text)">
        Fernway
      </text>
      <Bar x={474} y={27} width={38} />
      <Bar x={526} y={27} width={38} />
      <Bar x={578} y={27} width={34} />
      <PageBody page={page} />
    </svg>
  );
}

const LABEL: Record<SamplePageState['at'], string> = {
  loading: 'loading',
  form: 'empty form',
  filled: 'form filled in',
  code: 'asking for a code',
  welcome: 'signed up',
};

function PageBody({ page }: { page: SamplePageState }) {
  switch (page.at) {
    case 'loading':
      return (
        <g className="animate-pulse">
          <Bar x={200} y={104} width={150} height={18} />
          <Bar x={200} y={150} width={240} height={34} />
          <Bar x={200} y={200} width={240} height={34} />
          <Bar x={200} y={258} width={240} height={36} />
        </g>
      );
    case 'form':
    case 'filled': {
      const filled = page.at === 'filled';
      return (
        <g>
          <Title>Create your account</Title>
          <PageField y={142} label="Email" value={filled ? 'sam@fernway.test' : ''} />
          <PageField y={206} label="Password" value={filled ? '••••••••••••' : ''} />
          {page.fixed ? <PageButton x={200} width={240} /> : <PageButton x={418} width={240} />}
        </g>
      );
    }
    case 'code':
      return (
        <g>
          <Title>Check your email</Title>
          <text x="200" y="140" fontSize="13" fill="var(--text-secondary)">
            Enter the 6-digit code we sent you.
          </text>
          {[0, 1, 2, 3, 4, 5].map((digit) => (
            <rect
              key={digit}
              x={200 + digit * 41}
              y={164}
              width="35"
              height="44"
              rx="9"
              fill="var(--elevated)"
            />
          ))}
          <PageButton x={200} width={240} y={232} label="Continue" />
        </g>
      );
    case 'welcome':
      return (
        <g>
          <circle cx="320" cy="150" r="30" fill="var(--bot-teal)" />
          <path
            d="M307 151l9 9 18-19"
            fill="none"
            stroke="var(--bot-ink)"
            strokeWidth="5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <text
            x="320"
            y="218"
            fontSize="22"
            fontWeight="600"
            textAnchor="middle"
            fill="var(--text)"
          >
            Welcome, Sam
          </text>
          <text x="320" y="244" fontSize="13" textAnchor="middle" fill="var(--text-secondary)">
            Your account is ready.
          </text>
        </g>
      );
  }
}

function Bar({
  x,
  y,
  width,
  height = 8,
}: {
  x: number;
  y: number;
  width: number;
  height?: number;
}) {
  return (
    <rect
      x={x}
      y={y}
      width={width}
      height={height}
      rx={Math.min(8, height / 2)}
      fill="var(--elevated)"
    />
  );
}

function Title({ children }: { children: string }) {
  return (
    <text x="200" y="112" fontSize="22" fontWeight="600" fill="var(--text)">
      {children}
    </text>
  );
}

function PageField({ y, label, value }: { y: number; label: string; value: string }) {
  return (
    <g>
      <text x="200" y={y} fontSize="12" fill="var(--text-secondary)">
        {label}
      </text>
      <rect x="200" y={y + 8} width="240" height="34" rx="9" fill="var(--elevated)" />
      <text x="212" y={y + 30} fontSize="13" fill="var(--text)">
        {value}
      </text>
    </g>
  );
}

function PageButton({
  x,
  y = 276,
  width,
  label = 'Create account',
}: {
  x: number;
  y?: number;
  width: number;
  label?: string;
}) {
  return (
    <g>
      <rect x={x} y={y} width={width} height="38" rx="19" fill="var(--text)" />
      <text
        x={x + width / 2}
        y={y + 24}
        fontSize="13.5"
        fontWeight="600"
        textAnchor="middle"
        fill="var(--bg)"
      >
        {label}
      </text>
    </g>
  );
}
