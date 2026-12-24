import type { HorizonScore } from "@/lib/algorithm-scores";

const WIDTH = 280;
const HEIGHT = 220;
const LEFT = 38;
const RIGHT = 14;
const TOP = 14;
const BOTTOM = 44;
const PLOT_WIDTH = WIDTH - LEFT - RIGHT;
const PLOT_HEIGHT = HEIGHT - TOP - BOTTOM;
const TICKS = [0, 0.5, 1];

function percent(value: number | null) {
  return value == null ? "No data" : `${(value * 100).toFixed(1)}%`;
}

export function CalibrationChart({
  algorithm,
  horizon,
  score,
}: {
  algorithm: string;
  horizon: string;
  score: HorizonScore;
}) {
  const buckets = score.calibration ?? [];
  const points = buckets.flatMap((bucket) =>
    bucket.averageProbabilityUp != null && bucket.actualUpRate != null
      ? [{ ...bucket, x: bucket.averageProbabilityUp, y: bucket.actualUpRate }]
      : [],
  );
  if (points.length === 0) return null;

  const x = (value: number) => LEFT + value * PLOT_WIDTH;
  const y = (value: number) => TOP + (1 - value) * PLOT_HEIGHT;
  const title = `${algorithm}, ${horizon} backtest calibration`;

  return (
    <figure className="calibration-card">
      <h4>{algorithm}</h4>
      <svg className="calibration-chart" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={title}>
        <title>{title}</title>
        {TICKS.map((tick) => (
          <g key={tick}>
            <line className="calibration-grid-line" x1={x(tick)} x2={x(tick)} y1={TOP} y2={TOP + PLOT_HEIGHT} />
            <line className="calibration-grid-line" x1={LEFT} x2={LEFT + PLOT_WIDTH} y1={y(tick)} y2={y(tick)} />
            <text className="calibration-tick" x={x(tick)} y={TOP + PLOT_HEIGHT + 17} textAnchor="middle">
              {tick * 100}%
            </text>
            <text className="calibration-tick" x={LEFT - 6} y={y(tick) + 3} textAnchor="end">
              {tick * 100}%
            </text>
          </g>
        ))}
        <line
          className="calibration-perfect"
          x1={x(0)}
          x2={x(1)}
          y1={y(0)}
          y2={y(1)}
        />
        {points.map((point) => {
          const pointTitle = `${Math.round(point.lowerBound * 100)}-${Math.round(point.upperBound * 100)}% bin: ${
            point.sampleSize
          } predictions, average P(up) ${percent(point.averageProbabilityUp)}, actual up ${percent(point.actualUpRate)}`;
          return (
            <circle className="calibration-dot" key={point.lowerBound} cx={x(point.x)} cy={y(point.y)} r={5}>
              <title>{pointTitle}</title>
            </circle>
          );
        })}
        <text className="calibration-axis-label" x={LEFT + PLOT_WIDTH / 2} y={HEIGHT - 5} textAnchor="middle">
          Average stated P(up)
        </text>
        <text
          className="calibration-axis-label"
          transform={`translate(11 ${TOP + PLOT_HEIGHT / 2}) rotate(-90)`}
          textAnchor="middle"
        >
          Actual up rate
        </text>
      </svg>
      <figcaption>
        {score.sampleSize.toLocaleString("en-US")} predictions · {points.length} populated {points.length === 1 ? "bin" : "bins"}
      </figcaption>
      <details>
        <summary>View bin counts</summary>
        <div className="table-scroll">
          <table className="calibration-data">
          <thead>
            <tr>
              <th>P(up) bin</th>
              <th>Calls</th>
              <th>Average</th>
              <th>Actual up</th>
            </tr>
          </thead>
          <tbody>
            {buckets.map((bucket) => (
              <tr key={bucket.lowerBound}>
                <td>
                  {Math.round(bucket.lowerBound * 100)}-{Math.round(bucket.upperBound * 100)}%
                </td>
                <td>{bucket.sampleSize}</td>
                <td>{percent(bucket.averageProbabilityUp)}</td>
                <td>{percent(bucket.actualUpRate)}</td>
              </tr>
            ))}
          </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
