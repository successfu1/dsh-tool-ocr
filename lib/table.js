/**
 * Heuristic Markdown table reconstruction from line geometry.
 *
 * A wide horizontal gap inside a row starts a new cell; rows are clustered by
 * vertical overlap and columns by left-edge proximity. The layout is rebuilt
 * from geometry only: merged cells and complex headers are not resolved, and a
 * page without a tabular shape returns an empty string.
 *
 * The cell layout is exposed separately from the Markdown rendering so the
 * table re-read pass (`lib/cells.js`) can crop exactly the cells this geometry
 * found, and the same cells the tool then renders.
 */

/** Constraints for the heuristic table reconstruction. */
export const TABLE_MAX_ROWS = 30
export const TABLE_MAX_COLUMNS = 8
export const TABLE_CELL_MAX_CHARS = 80

/** Smallest number of cells and rows that reads as a table. */
const TABLE_MIN_CELLS = 4
const TABLE_MIN_ROWS = 2
const TABLE_MIN_COLUMNS = 2

/** Median of a numeric list. */
function median(values) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

/**
 * Group the lines of a page into a table grid, or return undefined when the
 * geometry does not look tabular.
 *
 * @param lines - the line model of one page (or of the whole document).
 * @returns the grid with cell geometry and the words each cell came from.
 */
export function tableLayout(lines) {
  const cells = []
  for (const line of lines ?? []) {
    if (!line || !line.text || !line.text.trim()) continue
    const words = Array.isArray(line.words)
      ? line.words.filter(word => Number.isFinite(word.x) && Number.isFinite(word.width))
      : []
    const confidenceOf = members => (members.length === 0
      ? Number(line.confidence) || 0
      : Math.min(...members.map(word => Number(word.confidence) || 0)))
    if (words.length > 1) {
      const lineHeight = line.height || Math.max(...words.map(word => word.height || 0))
      const gap = Math.max(12, lineHeight * 0.6)
      let cell
      for (const word of [...words].sort((a, b) => a.x - b.x)) {
        const right = word.x + word.width
        if (cell && word.x - cell.right <= gap) {
          cell.text = `${cell.text} ${word.text}`
          cell.members.push(word)
          cell.confidence = Math.min(cell.confidence, Number(word.confidence) || 0)
          if (right > cell.right) cell.right = right
        } else {
          cell = {
            text: word.text,
            x: word.x,
            right,
            y: word.y ?? line.y,
            height: word.height || lineHeight,
            confidence: Number(word.confidence) || 0,
            line,
            members: [word],
          }
          cells.push(cell)
        }
      }
    } else {
      cells.push({
        text: line.text,
        x: line.x,
        right: line.x + line.width,
        y: line.y,
        height: line.height,
        confidence: confidenceOf([]),
        line,
        members: words.length === 1 ? [words[0]] : [],
      })
    }
  }
  if (cells.length < TABLE_MIN_CELLS) return undefined
  const rowTolerance = Math.max(6, median(cells.map(cell => cell.height)) * 0.5)
  const rows = []
  for (const cell of [...cells].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const center = cell.y + cell.height / 2
    const row = rows.find(item => Math.abs(item.center - center) <= rowTolerance)
    if (row) {
      row.cells.push(cell)
      row.center = (row.center * (row.cells.length - 1) + center) / row.cells.length
    } else {
      rows.push({ center, cells: [cell] })
    }
  }
  const grid = rows
    .map(row => ({ center: row.center, cells: [...row.cells].sort((a, b) => a.x - b.x) }))
    .filter(row => row.cells.length >= 2)
  if (grid.length < TABLE_MIN_ROWS) return undefined
  const columnTolerance = Math.max(10, median(cells.map(cell => cell.right - cell.x)) * 0.4)
  const columns = []
  for (const cell of [...cells].sort((a, b) => a.x - b.x)) {
    const last = columns[columns.length - 1]
    if (last && cell.x <= last.right + columnTolerance) {
      last.right = Math.max(last.right, cell.right)
    } else {
      columns.push({ left: cell.x, right: cell.right })
    }
  }
  if (columns.length < TABLE_MIN_COLUMNS) return undefined
  return { grid, columns, cells }
}

/** Column index of one cell: the column whose left edge it sits closest to. */
function columnIndexOf(columns, cell) {
  let best = 0
  let bestDistance = Infinity
  columns.forEach((column, index) => {
    const distance = Math.abs(cell.x - column.left)
    if (distance < bestDistance) {
      bestDistance = distance
      best = index
    }
  })
  return best
}

/** One row of the layout as an array of Markdown cell texts. */
export function rowValues(layout, row) {
  const width = Math.min(layout.columns.length, TABLE_MAX_COLUMNS)
  const values = new Array(width).fill('')
  for (const cell of row.cells) {
    const index = columnIndexOf(layout.columns, cell)
    if (index >= width) continue
    const value = cell.text.split('|').join(String.fromCharCode(92) + '|').replace(/\s+/g, ' ').trim().slice(0, TABLE_CELL_MAX_CHARS)
    values[index] = values[index] ? `${values[index]} ${value}` : value
  }
  return values
}

/**
 * Render one layout as a Markdown table.
 *
 * @param layout - the result of {@link tableLayout}.
 * @returns the Markdown table, or an empty string when nothing was found.
 */
export function layoutToMarkdown(layout) {
  if (layout === undefined) return ''
  const head = rowValues(layout, layout.grid[0])
  const body = layout.grid.slice(1, TABLE_MAX_ROWS).map(row => rowValues(layout, row))
  return [
    `| ${head.join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
    ...body.map(values => `| ${values.join(' | ')} |`),
  ].join('\n')
}

/**
 * Reconstruct a simple Markdown table when the page looks tabular.
 *
 * @param lines - the line model of one page (or of the whole document).
 * @returns the Markdown table, or an empty string.
 */
export function buildMarkdownTable(lines) {
  return layoutToMarkdown(tableLayout(lines))
}
