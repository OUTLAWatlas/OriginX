// Diagrams for the two mechanisms PRODUCT.md names as the protocol's actual
// differentiators. Flat, labeled, no illustration standing in for a real
// figure -- these show the mechanism, not decorate the section.

export function SeedDiagram() {
  return (
    <svg viewBox="0 0 640 200" className="w-full" role="img" aria-label="Committed-seed determinism diagram">
      <rect x="16" y="84" width="120" height="32" fill="none" stroke="var(--color-tag)" strokeWidth="1.5" />
      <text x="76" y="104" textAnchor="middle" fontFamily="var(--font-mono)" fontSize="11" fill="var(--color-tag)">
        public seed
      </text>

      <line x1="136" y1="100" x2="176" y2="60" stroke="var(--color-rule-strong)" strokeWidth="1" />
      <line x1="136" y1="100" x2="176" y2="140" stroke="var(--color-rule-strong)" strokeWidth="1" />

      {[
        { y: 24, label: "party A" },
        { y: 148, label: "party B" },
      ].map((lane) => (
        <g key={lane.label}>
          <text x="176" y={lane.y - 8} fontFamily="var(--font-sans)" fontSize="10" fill="var(--color-ink-faint)">
            {lane.label}
          </text>
          {["permutation", "evaluate", "shapley value"].map((step, i) => (
            <g key={step}>
              <rect
                x={176 + i * 154}
                y={lane.y}
                width="136"
                height="28"
                fill="none"
                stroke="var(--color-rule-strong)"
                strokeWidth="1"
              />
              <text
                x={176 + i * 154 + 68}
                y={lane.y + 18}
                textAnchor="middle"
                fontFamily="var(--font-mono)"
                fontSize="10"
                fill="var(--color-ink-soft)"
              >
                {step}
              </text>
              {i < 2 && (
                <line
                  x1={176 + i * 154 + 136}
                  y1={lane.y + 14}
                  x2={176 + (i + 1) * 154}
                  y2={lane.y + 14}
                  stroke="var(--color-rule-strong)"
                  strokeWidth="1"
                />
              )}
            </g>
          ))}
        </g>
      ))}

      <line x1="620" y1="38" x2="620" y2="162" stroke="var(--color-ok)" strokeWidth="1.5" strokeDasharray="3 3" />
      <text
        x="628"
        y="104"
        fontFamily="var(--font-mono)"
        fontSize="10"
        fill="var(--color-ok)"
        transform="rotate(90 628 104)"
      >
        byte-identical
      </text>
    </svg>
  );
}

export function BisectionDiagram() {
  const traceSteps = 14;
  const disputedStep = 9;
  const trees = 8;
  const disputedTree = 5;

  return (
    <svg viewBox="0 0 640 260" className="w-full" role="img" aria-label="Two-level bisection dispute diagram">
      <text x="0" y="16" fontFamily="var(--font-mono)" fontSize="10" fill="var(--color-ink-faint)">
        level 1 -- evaluation trace ({traceSteps} steps)
      </text>
      {Array.from({ length: traceSteps }, (_, i) => (
        <rect
          key={i}
          x={i * 45}
          y={26}
          width="40"
          height="20"
          fill={i === disputedStep ? "var(--color-tag)" : "none"}
          stroke={i === disputedStep ? "var(--color-tag)" : "var(--color-rule-strong)"}
          strokeWidth="1"
        />
      ))}

      <line
        x1={disputedStep * 45 + 20}
        y1="46"
        x2={disputedStep * 45 + 20}
        y2="78"
        stroke="var(--color-ink-faint)"
        strokeWidth="1"
      />
      <text x="0" y="94" fontFamily="var(--font-mono)" fontSize="10" fill="var(--color-ink-faint)">
        bisect -&gt; 1 disputed step, isolates one model evaluation
      </text>

      <text x="0" y="130" fontFamily="var(--font-mono)" fontSize="10" fill="var(--color-ink-faint)">
        level 2 -- that model's per-tree outputs ({trees} trees)
      </text>
      {Array.from({ length: trees }, (_, i) => (
        <rect
          key={i}
          x={i * 78}
          y={140}
          width="70"
          height="24"
          fill={i === disputedTree ? "var(--color-tag)" : "none"}
          stroke={i === disputedTree ? "var(--color-tag)" : "var(--color-rule-strong)"}
          strokeWidth="1"
        />
      ))}

      <line
        x1={disputedTree * 78 + 35}
        y1="164"
        x2={disputedTree * 78 + 35}
        y2="196"
        stroke="var(--color-ink-faint)"
        strokeWidth="1"
      />

      <rect
        x={disputedTree * 78 + 35 - 100}
        y="206"
        width="200"
        height="34"
        fill="none"
        stroke="var(--color-tag)"
        strokeWidth="1.5"
      />
      <text
        x={disputedTree * 78 + 35}
        y="227"
        textAnchor="middle"
        fontFamily="var(--font-mono)"
        fontSize="11"
        fontWeight="500"
        fill="var(--color-tag)"
      >
        replay this one tree on-chain
      </text>
    </svg>
  );
}
