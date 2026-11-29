import { useId } from "react";

const SHIELD = "M128 14C158 34 192 42 220 42V118C220 182 180 220 128 242C76 220 36 182 36 118V42C64 42 98 34 128 14Z";
const FACE =
  "M100 208C101 198 100 189 96 180C86 165 82 151 82 135C82 103 106 77 136 77C160 77 176 95 176 117C176 121 175 124 176 127L185 141C187 144 185 147 182 147H178C179 151 179 154 177 156C179 159 178 162 175 163C176 169 172 173 164 173C158 173 153 175 151 181C149 189 149 198 150 206C134 212 116 212 100 208Z";

/** The Likeness Guard mark: a profile and its faint copy inside a shield. */
export function LogoMark({ className }: { className?: string }) {
  const id = useId();
  return (
    <svg viewBox="0 0 256 256" className={className} aria-hidden>
      <defs>
        <linearGradient id={`${id}g`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#3b72a4" />
          <stop offset="1" stopColor="#1d3f64" />
        </linearGradient>
        <clipPath id={`${id}c`}>
          <path d={SHIELD} />
        </clipPath>
      </defs>
      <path d={SHIELD} fill={`url(#${id}g)`} />
      <g clipPath={`url(#${id}c)`}>
        <path d={FACE} transform="translate(-22 0)" fill="#fff" fillOpacity={0.3} />
        <path d={FACE} transform="translate(4 0)" fill="#fff" />
      </g>
    </svg>
  );
}
