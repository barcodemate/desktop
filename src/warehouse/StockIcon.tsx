import React from "react";

// The supply each kind of printer takes, drawn in the corner of its card:
// a sheet of labels for the office printer, a roll for the label printers.
export function StockIcon({ kind }: { kind: "office" | "thermal" | "zebra" }) {
  return (
    <svg
      className="wh-stock-icon"
      width="60"
      height="60"
      viewBox="0 0 64 64"
      fill="none"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      {kind === "office" ? (
        <g transform="rotate(7 32 32)">
          {/* A sheet of thirty labels, the first few already printed. */}
          <rect
            x="13"
            y="5"
            width="38"
            height="54"
            rx="1.5"
            fill="#fbfaf5"
            stroke="#7d8785"
            strokeWidth="1.2"
          />
          {[0, 1, 2, 3, 4, 5].flatMap((row) =>
            [0, 1, 2].map((column) => (
              <rect
                key={`${row}-${column}`}
                x={16 + column * 11}
                y={9 + row * 8}
                width="10"
                height="7"
                rx="1.2"
                fill="#fff"
                stroke="#b9c2bc"
                strokeWidth="0.8"
              />
            )),
          )}
          <path
            d="M18 11v3m1.5-3v3m1.5-3v3m2-3v3m1-3v3M29 11v3m1.5-3v3m1.5-3v3m2-3v3m1-3v3M40 11v3m1.5-3v3m1.5-3v3m2-3v3m1-3v3M18 19v3m1.5-3v3m1.5-3v3m2-3v3m1-3v3"
            stroke="#465052"
            strokeWidth="0.8"
            strokeLinecap="butt"
          />
        </g>
      ) : (
        <g>
          {/* A roll of die-cut labels with the first ones unwound. */}
          <path
            d="M27 49L58 54V44L27 39Z"
            fill="#eadfc6"
            stroke="#b5a47f"
            strokeWidth="1"
          />
          {kind === "zebra" ? (
            <path
              d="M31 41.5L55 45.4V52L31 48.1Z"
              fill="#fff"
              stroke="#b9c2bc"
              strokeWidth="0.8"
            />
          ) : (
            <path
              d="M31 41.5L41 43.1V49.7L31 48.1ZM44 43.6L55 45.4V52L44 50.2Z"
              fill="#fff"
              stroke="#b9c2bc"
              strokeWidth="0.8"
            />
          )}
          <path
            d={
              kind === "zebra"
                ? "M34 43.6v3.6m1.5-3.4v3.6m1.5-3.3v3.6m2-3.3v3.6m1-3.4v3.6m2-3.3v3.6m1.5-3.3v3.6m1.5-3.4v3.6m2-3.3v3.6m1-3.4v3.6"
                : "M33 43.4v3.6m1.5-3.4v3.6m1.5-3.3v3.6m2-3.3v3.6M46 45.5v3.6m1.5-3.4v3.6m1.5-3.3v3.6m2-3.3v3.6"
            }
            stroke="#465052"
            strokeWidth="0.8"
            strokeLinecap="butt"
          />
          <ellipse
            cx="25"
            cy="29"
            rx="17"
            ry="20"
            fill="#fbfaf5"
            stroke="#7d8785"
            strokeWidth="1.2"
          />
          <ellipse cx="25" cy="29" rx="13" ry="15.5" stroke="#c2cac4" />
          <ellipse cx="25" cy="29" rx="9.5" ry="11.5" stroke="#c2cac4" />
          <ellipse
            cx="25"
            cy="29"
            rx="5.5"
            ry="6.8"
            fill="#c9b48a"
            stroke="#9c8659"
            strokeWidth="1"
          />
          <ellipse
            cx="25"
            cy="29"
            rx="3"
            ry="3.8"
            fill="#fff"
            stroke="#9c8659"
            strokeWidth="0.8"
          />
        </g>
      )}
    </svg>
  );
}
