/**
 * What he is doing: his mouth moves while he talks, his eyes go up while he thinks, he winks as his bubble
 * is put away, and his eyes close when he sleeps.
 */
export type Mood = 'thinking' | 'talking' | 'idle' | 'asleep';

/**
 * Claude as the setup draws him: a square jaw, a quiff, stubble, headphones round his neck and a T-shirt a size too
 * small, leaning in from the right edge of the screen. The moving parts and their colours are in claude-guide.css; the
 * T-shirt is the kiosk's own accent colour.
 */
export default function ClaudeFigure({ mood }: Readonly<{ mood: Mood }>) {
  return (
    <svg className={`claude-figure is-${mood}`} viewBox="0 0 300 330" aria-hidden="true">
      <g className="claude-figure-body">
        {/* The headphones' band, behind his neck. */}
        <path className="band" d="M104 226 C84 176 118 158 160 158 C202 158 236 176 216 226" />
        {/* Shoulders and arms, in the T-shirt. */}
        <path
          className="shirt"
          d="M34 330 C18 262 28 218 72 204 C100 196 122 194 131 182 L189 182 C198 194 220 196 248 204 C292 218 302 262 286 330 Z"
        />
        <path className="shirt-shade" d="M72 330 C76 300 73 274 64 250 M248 330 C244 300 247 274 256 250" />
        <path className="shirt-shade" d="M102 266 C122 284 146 284 160 270 C174 284 198 284 218 266" />
        <path className="skin" d="M28 330 C22 306 23 290 27 272 C42 284 62 286 74 279 C79 296 78 314 76 330 Z" />
        <path
          className="skin"
          d="M292 330 C298 306 297 290 293 272 C278 284 258 286 246 279 C241 296 242 314 244 330 Z"
        />
        {/* Neck and collar. */}
        <path className="skin-shade" d="M129 146 L129 190 C140 212 180 212 191 190 L191 146 Z" />
        <path className="collar" d="M127 186 C138 217 182 217 193 186" />
        {/* The headphones, resting on his chest. */}
        <path className="band" d="M109 214 C107 204 106 200 105 193 M211 214 C213 204 214 200 215 193" />
        <rect className="cup" x="89" y="208" width="32" height="44" rx="14" transform="rotate(12 105 230)" />
        <rect className="cup" x="199" y="208" width="32" height="44" rx="14" transform="rotate(-12 215 230)" />
      </g>
      <g className="claude-figure-head">
        <ellipse className="skin-shade" cx="97" cy="106" rx="10" ry="16" />
        <ellipse className="skin-shade" cx="223" cy="106" rx="10" ry="16" />
        <path
          className="skin"
          d="M100 74 C100 40 220 40 220 74 L219 118 C218 142 206 156 190 168 C176 178 144 178 130 168 C114 156 102 142 101 118 Z"
        />
        {/* Stubble along the jaw. */}
        <path
          className="stubble"
          d="M101 112 C102 142 114 156 130 168 C144 178 176 178 190 168 C206 156 218 142 219 112 C212 128 202 134 190 133 C176 124 144 124 130 133 C118 134 108 128 101 112 Z"
        />
        {/* Hair: short sides and a swept quiff. */}
        <path
          className="hair"
          d="M97 96 C90 62 98 36 124 26 C142 8 196 4 222 24 C238 36 232 62 224 96 L218 78 C214 66 206 60 196 60 C172 64 142 62 122 54 C112 60 104 68 102 80 Z"
        />
        <path className="hair-shine" d="M130 34 C152 20 186 18 210 32 M142 46 C164 38 188 38 206 46" />
        <g className="brows">
          <path d="M118 87 C126 80 138 80 146 85" />
          <path d="M174 85 C182 80 194 80 202 87" />
        </g>
        <g className="eye is-left">
          <ellipse className="white" cx="133" cy="101" rx="12" ry="8.5" />
          <g className="pupil">
            <circle className="iris" cx="131" cy="101" r="6.5" />
            <circle className="glint" cx="133.5" cy="99" r="2" />
          </g>
          <path className="eyelid" d="M119 102 C120 86 146 86 147 102 C141 94 125 94 119 102 Z" />
          <path className="lash" d="M120 101 C125 94 141 94 146 101" />
        </g>
        <path className="shut is-left" d="M121 101 C127 108 139 108 145 101" />
        <g className="eye is-right">
          <ellipse className="white" cx="187" cy="101" rx="12" ry="8.5" />
          <g className="pupil">
            <circle className="iris" cx="185" cy="101" r="6.5" />
            <circle className="glint" cx="187.5" cy="99" r="2" />
          </g>
          <path className="eyelid" d="M173 102 C174 86 200 86 201 102 C195 94 179 94 173 102 Z" />
          <path className="lash" d="M174 101 C179 94 195 94 200 101" />
        </g>
        <path className="shut is-right" d="M175 101 C181 108 193 108 199 101" />
        <path className="nose" d="M161 100 C158 112 154 119 156 122 C158 125 164 125 167 123" />
        <g className="mouth">
          <path className="smile" d="M138 143 C150 156 172 156 184 140 C172 146 152 147 138 143 Z" />
          <path className="lip" d="M136 142 C150 148 172 147 186 138" />
        </g>
        <path className="cleft" d="M160 164 L160 169" />
      </g>
    </svg>
  );
}
