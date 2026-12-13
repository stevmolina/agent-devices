import React from 'react'
import Svg, { Circle, Ellipse, G, Path, Rect } from 'react-native-svg'

const ink = '#000'
const white = '#fff'
const lime = '#B9FF5E'
const blue = '#C7DEFF'

// An interchange on the line that runs through the agenda and the two rooms.
function Rosette({ x, y, r, fill = lime }: { x: number; y: number; r: number; fill?: string }) {
  return (
    <G transform={`translate(${x} ${y})`} stroke="none" fill={fill}>
      {[0, 30, 60, 90, 120, 150].map((a) => (
        <Rect key={a} x={-r} y={-r * 0.14} width={2 * r} height={r * 0.28} transform={`rotate(${a})`} />
      ))}
    </G>
  )
}

export function RouteLine() {
  return (
    <Svg viewBox="0 0 212 84" width="100%" height="100%">
      <Path
        d="M10 55H47C65 55 65 23 84 23H103C127 23 119 45 141 45H173"
        stroke={ink}
        strokeWidth={4}
        fill="none"
      />
      <Circle cx={10} cy={55} r={7} fill={white} stroke={ink} strokeWidth={4} />
      <Rosette x={173} y={45} r={37} />
      <Circle cx={173} cy={45} r={7} />
    </Svg>
  )
}

function Palm({ x, y, scale = 1 }: { x: number; y: number; scale?: number }) {
  return (
    <G transform={`translate(${x} ${y}) scale(${scale})`} strokeWidth={1.7}>
      <Ellipse cx={3} cy={0} rx={15} ry={5} fill={ink} />
      <Path fill={white} d="M-12-22L-9-2Q0 3 9-2L12-22Z" />
      <Ellipse cx={0} cy={-22} rx={12} ry={4} fill={ink} />
      <Path d="M0-21Q-8-49-20-52M1-22Q5-41 19-43M0-22V-59" fill="none" />
      <Path
        d="M-3-42Q-12-67-33-49Q-14-51-8-35ZM-6-31Q-17-48-28-31Q-17-36-6-31ZM0-43Q-14-62 4-74Q10-62 0-43Z"
        fill={lime}
      />
      <Path d="M3-34Q9-59 30-45Q20-46 16-36L12-38L13-34ZM1-50Q3-65 22-61L13-57L12-52L10-54Z" fill={ink} />
    </G>
  )
}

function Chair({ x, y, front }: { x: number; y: number; front?: boolean }) {
  return (
    <G transform={`translate(${x} ${y})`} strokeWidth={1.8}>
      <Path d="M-10-13V0M10-13V0M0-8V5" />
      <Path d="M-13-14L0-21L13-14L0-7Z" fill={white} />
      <Path d={front ? 'M-13-14V-28L0-21V-7Z' : 'M0-21V-35L13-28V-14Z'} fill={ink} />
    </G>
  )
}

function Worktable({ long, accent }: { long: boolean; accent: string }) {
  return (
    <G transform="translate(103 143)">
      <Chair x={3} y={-7} />
      <Chair x={36} y={9} />
      {long && <Chair x={68} y={25} />}
      <G transform={long ? 'scale(1.18 1)' : undefined}>
        {long ? (
          <>
            <Path d="M-39 0V23M31 31V58M68 12V37" strokeWidth={4} />
            <Path fill={ink} d="M-43-4V1L32 39L73 18V13Z" />
            <Path fill={accent} d="M-43-4L-2-24L73 13L32 34Z" />
          </>
        ) : (
          <>
            <Path d="M13 13V39" strokeWidth={6} />
            <Ellipse cx={13} cy={40} rx={15} ry={6} fill={ink} />
            <Ellipse cx={13} cy={10} rx={51} ry={26} fill={ink} />
            <Ellipse cx={13} cy={6} rx={51} ry={26} fill={accent} />
          </>
        )}
        <Path fill={white} d="M-17-4L-1-12L14-5L-2 3Z" />
        <Path fill={ink} d="M-17-4L-20-18L-5-11L-2 3Z" />
        <Path fill={white} d="M17 14L36 5L50 12L31 21Z" />
        <Path fill={ink} d="M36 5L39-10L53-3L50 12Z" />
        <Path d="M7-4V-12H15V-4Q11-1 7-4Z" fill={white} />
        <Ellipse cx={11} cy={-12} rx={4} ry={2} />
      </G>
      <Chair x={-32} y={32} front />
      <Chair x={0} y={48} front />
      {long && <Chair x={33} y={64} front />}
    </G>
  )
}

function Studio({ workshop, accent }: { workshop?: boolean; accent: string }) {
  return (
    <G stroke={ink} strokeWidth={2} strokeLinejoin="round">
      <Path d="M3 165L110 111L225 169L118 224Z" fill={ink} />
      <Path d="M0 150L108 96L220 152V163L112 217L0 161Z" fill={white} />
      <Path d="M0 150L108 96L220 152L112 206Z" fill={workshop ? blue : white} />
      <Path d="M112 206V217M0 150V62L108 8L220 64V152L108 96Z" fill={white} />
      <Path d="M108 8V96" />
      <G transform="matrix(1 -.5 0 1 0 150)">
        {[7, 39, 71].map((x) => (
          <G transform={`translate(${x} 0)`} key={x}>
            <Path d={workshop ? 'M0-9V-78H26V-9Z' : 'M0-9V-60A13 17 0 0 1 26-60V-9Z'} fill={blue} />
            <Path d="M0-53H26M13-76V-9M0-32H26" />
            <Path d="M5-39L9-43M17-17L22-22" stroke={white} />
          </G>
        ))}
      </G>
      <G transform="matrix(1 .5 0 1 108 8)">
        <Rect x={23} y={17} width={67} height={40} fill={ink} />
        <Rect x={26} y={20} width={61} height={34} fill={white} />
        {workshop ? (
          <Path d="M31 48L43 35L55 43L75 26H64M75 26V37" fill="none" strokeWidth={3} />
        ) : (
          <Rosette x={56} y={37} r={15} fill={ink} />
        )}
        <Path d="M50 64H62M56 57V64" />
      </G>
      <Path d="M0 62L108 8L220 64L226 61L108 2L-6 59Z" fill={white} />
      <Path d="M-6 59L0 62V150L-6 147ZM220 64L226 61V149L220 152Z" fill={ink} />
      {workshop ? (
        <G>
          <Path d="M49 46V74M91 25V53" fill="none" />
          <Path d="M34 83Q49 57 64 83ZM76 62Q91 36 106 62Z" fill={accent} />
        </G>
      ) : (
        <G transform="matrix(1 -.5 0 1 0 62)">
          {Array.from({ length: 9 }, (_, i) => (
            <Path
              key={i}
              transform={`translate(${12 * i} 0)`}
              d="M0 0H12L27 22V30H15V22Z"
              fill={i % 2 ? white : ink}
            />
          ))}
          <Path d="M15 22H123" />
        </G>
      )}
      <Palm x={194} y={147} scale={0.83} />
      <Worktable long={!!workshop} accent={accent} />
      {!workshop && <Palm x={24} y={154} scale={0.77} />}
    </G>
  )
}

// Two independent, deliberately floating vignettes. No inferred floor plan.
export const Studios = React.memo(function Studios({ patio, taller }: { patio: boolean; taller: boolean }) {
  return (
    <Svg width="100%" height="100%" viewBox="0 0 520 300">
      <Rect width={520} height={300} fill={blue} />
      <Path
        d="M-4 243H43Q56 243 69 256L86 273Q96 283 112 283H175Q191 283 202 272L301 173Q312 162 327 162H522"
        fill="none"
        stroke={ink}
        strokeWidth={3}
      />
      <Path
        d="M217 0V35Q217 45 227 55L243 71Q253 81 253 94V220"
        stroke={white}
        strokeWidth={3}
        fill="none"
        strokeDasharray="6 6"
      />
      <Path d="M253 123L247 117M253 123L259 117" stroke={ink} strokeWidth={2} />
      {[16, 28, 40, 52, 64].map((x) => (
        <Path
          key={x}
          d={`M${x} 27V71 M${x + 429} 216V260`}
          stroke={ink}
          strokeDasharray="2 9"
          strokeWidth={2}
        />
      ))}
      <G transform="translate(24 24)">
        <Studio accent={patio ? lime : '#DDD'} />
      </G>
      <G transform="translate(273 56)">
        <Studio workshop accent={taller ? lime : '#DDD'} />
      </G>
      <Circle cx={137} cy={283} r={7} fill={white} stroke={ink} strokeWidth={3} />
      <Circle cx={253} cy={221} r={7} fill={white} stroke={ink} strokeWidth={3} />
      <Rosette x={468} y={42} r={25} fill={ink} />
    </Svg>
  )
})

export function Parrilla() {
  return (
    <Svg width="100%" height="100%" viewBox="0 0 225 165">
      <G stroke={ink} strokeWidth={3} fill="none" strokeLinejoin="round">
        <Path d="M22 161L180 82M56 178L214 99M72 134V174M196 76V151" strokeWidth={6} />
        <Path d="M8 102L143 35L219 73V88L84 155L8 117Z" fill={ink} />
        <Path d="M8 102L143 35L219 73L84 140Z" fill={white} />
        {Array.from({ length: 13 }, (_, i) => (
          <Path key={i} d={`M${16 + i * 10} ${98 - i * 5}l76 38`} strokeWidth={4} />
        ))}
        <Path d="M101 149L126 137M149 125L173 113" stroke={white} />
        <G transform="translate(70 100) rotate(-27)">
          <Path d="M-23-10Q-1-22 23-10C35-3 29 9 17 6Q0-1-16 6C-29 12-35-3-23-10Z" fill="#FF623E" />
          <Path d="M-16-12L-12-4M-3-15L0-7M10-14L13-6" />
        </G>
        <Path
          d="M143 84C118 84 114 66 125 40Q132 50 139 48C133 34 156 19 148 2C184 22 156 46 173 52Q179 46 179 39C194 71 174 86 143 84Z"
          fill="#FF623E"
        />
        <Path d="M148 83C132 74 143 59 151 48Q150 65 162 66Q169 83 148 83Z" fill={white} />
        <Path d="M59 65C92 41 41 39 73 12M88 52C117 32 73 24 100-2" strokeWidth={9} />
      </G>
      <Rosette x={22} y={39} r={17} fill={white} />
      <Rosette x={205} y={18} r={11} fill={ink} />
    </Svg>
  )
}
