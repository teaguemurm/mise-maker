using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;

namespace Hexbound;

/// <summary>
/// Self-contained proportional 5x7 pixel-UI font rendered to a single Texture2D atlas.
/// Requires zero MGCB content pipeline or external font files.
/// </summary>
public sealed class BitmapFont : IDisposable
{
    private const int CellW = 6;
    private const int CellH = 8;
    private const int FirstChar = 32;
    private const int LastChar = 126;
    private const int Cols = 16;

    private readonly Texture2D _atlas;
    private readonly int[] _widths = new int[LastChar - FirstChar + 1];

    public int LineHeight => 9;

    public BitmapFont(GraphicsDevice device)
    {
        var count = LastChar - FirstChar + 1;
        var rows = (count + Cols - 1) / Cols;
        var texW = Cols * CellW;
        var texH = rows * CellH;
        var pixels = new Color[texW * texH];

        for (var c = FirstChar; c <= LastChar; c++)
        {
            var idx = c - FirstChar;
            var glyph = GetGlyph((char)c);
            var maxCol = 0;
            var gx = (idx % Cols) * CellW;
            var gy = (idx / Cols) * CellH;

            for (var r = 0; r < glyph.Length && r < CellH; r++)
            {
                var rowBits = glyph[r];
                for (var col = 0; col < 5; col++)
                {
                    if ((rowBits & (1 << (4 - col))) != 0)
                    {
                        pixels[(gy + r) * texW + (gx + col)] = Color.White;
                        if (col + 1 > maxCol) maxCol = col + 1;
                    }
                }
            }

            _widths[idx] = c == ' ' ? 3 : Math.Max(2, maxCol);
        }

        _atlas = new Texture2D(device, texW, texH);
        _atlas.SetData(pixels);
    }

    public int MeasureWidth(string text, int scale = 1)
    {
        if (string.IsNullOrEmpty(text)) return 0;
        var w = 0;
        foreach (var ch in text)
        {
            var mapped = MapChar(ch);
            w += (_widths[mapped - FirstChar] + 1) * scale;
        }
        return Math.Max(0, w - scale);
    }

    public void Draw(SpriteBatch sb, string text, Vector2 pos, Color color, int scale = 1, bool shadow = true)
    {
        if (string.IsNullOrEmpty(text)) return;
        if (shadow)
        {
            DrawRaw(sb, text, new Vector2(pos.X + scale, pos.Y + scale), new Color(8, 10, 16, (int)(color.A * 0.85f)), scale);
        }
        DrawRaw(sb, text, pos, color, scale);
    }

    public void DrawCentered(SpriteBatch sb, string text, float centerX, float y, Color color, int scale = 1, bool shadow = true)
    {
        var w = MeasureWidth(text, scale);
        Draw(sb, text, new Vector2(MathF.Round(centerX - w * 0.5f), MathF.Round(y)), color, scale, shadow);
    }

    public void DrawRight(SpriteBatch sb, string text, float rightX, float y, Color color, int scale = 1, bool shadow = true)
    {
        var w = MeasureWidth(text, scale);
        Draw(sb, text, new Vector2(MathF.Round(rightX - w), MathF.Round(y)), color, scale, shadow);
    }

    public int DrawWrapped(SpriteBatch sb, string text, Vector2 pos, float maxWidth, Color color, int scale = 1, bool shadow = true)
    {
        if (string.IsNullOrWhiteSpace(text)) return 0;
        var words = text.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        var line = "";
        var y = pos.Y;
        var lineStep = (LineHeight + 2) * scale;
        var lines = 0;

        foreach (var word in words)
        {
            var candidate = line.Length == 0 ? word : $"{line} {word}";
            if (line.Length > 0 && MeasureWidth(candidate, scale) > maxWidth)
            {
                Draw(sb, line, new Vector2(pos.X, y), color, scale, shadow);
                y += lineStep;
                lines++;
                line = word;
            }
            else
            {
                line = candidate;
            }
        }

        if (line.Length > 0)
        {
            Draw(sb, line, new Vector2(pos.X, y), color, scale, shadow);
            lines++;
        }

        return lines * lineStep;
    }

    private void DrawRaw(SpriteBatch sb, string text, Vector2 pos, Color color, int scale)
    {
        var x = MathF.Round(pos.X);
        var y = MathF.Round(pos.Y);
        foreach (var ch in text)
        {
            var mapped = MapChar(ch);
            var idx = mapped - FirstChar;
            var src = new Rectangle((idx % Cols) * CellW, (idx / Cols) * CellH, CellW, CellH);
            var dst = new Rectangle((int)x, (int)y, CellW * scale, CellH * scale);
            sb.Draw(_atlas, dst, src, color);
            x += (_widths[idx] + 1) * scale;
        }
    }

    private static char MapChar(char ch)
    {
        if (ch is >= (char)FirstChar and <= (char)LastChar) return ch;
        return ch switch
        {
            '·' or '•' => '.',
            '—' or '–' => '-',
            '→' => '>',
            '←' => '<',
            '×' => 'x',
            '’' or '‘' => '\'',
            '“' or '”' => '"',
            _ => '?',
        };
    }

    private static byte[] GetGlyph(char c) => c switch
    {
        ' ' => [0, 0, 0, 0, 0, 0, 0],
        '!' => [0b01000, 0b01000, 0b01000, 0b01000, 0b01000, 0b00000, 0b01000],
        '"' => [0b10100, 0b10100, 0b00000, 0b00000, 0b00000, 0b00000, 0b00000],
        '#' => [0b01010, 0b11111, 0b01010, 0b01010, 0b11111, 0b01010, 0b00000],
        '$' => [0b00100, 0b01111, 0b10100, 0b01110, 0b00101, 0b11110, 0b00100],
        '%' => [0b11001, 0b11010, 0b00100, 0b01000, 0b10011, 0b00011, 0b00000],
        '&' => [0b01100, 0b10010, 0b01100, 0b10101, 0b10010, 0b01101, 0b00000],
        '\'' => [0b01000, 0b01000, 0b00000, 0b00000, 0b00000, 0b00000, 0b00000],
        '(' => [0b00100, 0b01000, 0b10000, 0b10000, 0b10000, 0b01000, 0b00100],
        ')' => [0b10000, 0b01000, 0b00100, 0b00100, 0b00100, 0b01000, 0b10000],
        '*' => [0b00000, 0b10101, 0b01110, 0b11111, 0b01110, 0b10101, 0b00000],
        '+' => [0b00000, 0b00100, 0b00100, 0b11111, 0b00100, 0b00100, 0b00000],
        ',' => [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b01000, 0b10000],
        '-' => [0b00000, 0b00000, 0b00000, 0b11110, 0b00000, 0b00000, 0b00000],
        '.' => [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b11000, 0b11000],
        '/' => [0b00001, 0b00010, 0b00100, 0b01000, 0b10000, 0b00000, 0b00000],
        '0' => [0b01110, 0b10011, 0b10101, 0b10101, 0b11001, 0b10001, 0b01110],
        '1' => [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
        '2' => [0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111],
        '3' => [0b01110, 0b10001, 0b00001, 0b00110, 0b00001, 0b10001, 0b01110],
        '4' => [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010],
        '5' => [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110],
        '6' => [0b01110, 0b10000, 0b11110, 0b10001, 0b10001, 0b10001, 0b01110],
        '7' => [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],
        '8' => [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],
        '9' => [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00010, 0b01100],
        ':' => [0b00000, 0b01000, 0b01000, 0b00000, 0b01000, 0b01000, 0b00000],
        ';' => [0b00000, 0b01000, 0b01000, 0b00000, 0b01000, 0b01000, 0b10000],
        '<' => [0b00010, 0b00100, 0b01000, 0b10000, 0b01000, 0b00100, 0b00010],
        '=' => [0b00000, 0b00000, 0b11110, 0b00000, 0b11110, 0b00000, 0b00000],
        '>' => [0b01000, 0b00100, 0b00010, 0b00001, 0b00010, 0b00100, 0b01000],
        '?' => [0b01110, 0b10001, 0b00010, 0b00100, 0b00100, 0b00000, 0b00100],
        '@' => [0b01110, 0b10001, 0b10111, 0b10101, 0b10110, 0b10000, 0b01110],
        'A' => [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
        'B' => [0b11110, 0b10001, 0b10001, 0b11110, 0b10001, 0b10001, 0b11110],
        'C' => [0b01110, 0b10001, 0b10000, 0b10000, 0b10000, 0b10001, 0b01110],
        'D' => [0b11100, 0b10010, 0b10001, 0b10001, 0b10001, 0b10010, 0b11100],
        'E' => [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111],
        'F' => [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b10000],
        'G' => [0b01110, 0b10001, 0b10000, 0b10111, 0b10001, 0b10001, 0b01110],
        'H' => [0b10001, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
        'I' => [0b01110, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
        'J' => [0b00111, 0b00010, 0b00010, 0b00010, 0b10010, 0b10010, 0b01100],
        'K' => [0b10001, 0b10010, 0b10100, 0b11000, 0b10100, 0b10010, 0b10001],
        'L' => [0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11111],
        'M' => [0b10001, 0b11011, 0b10101, 0b10101, 0b10001, 0b10001, 0b10001],
        'N' => [0b10001, 0b11001, 0b10101, 0b10011, 0b10001, 0b10001, 0b10001],
        'O' => [0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
        'P' => [0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000],
        'Q' => [0b01110, 0b10001, 0b10001, 0b10001, 0b10101, 0b10010, 0b01101],
        'R' => [0b11110, 0b10001, 0b10001, 0b11110, 0b10100, 0b10010, 0b10001],
        'S' => [0b01111, 0b10000, 0b10000, 0b01110, 0b00001, 0b00001, 0b11110],
        'T' => [0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100],
        'U' => [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
        'V' => [0b10001, 0b10001, 0b10001, 0b10001, 0b01010, 0b01010, 0b00100],
        'W' => [0b10001, 0b10001, 0b10001, 0b10101, 0b10101, 0b11011, 0b10001],
        'X' => [0b10001, 0b01010, 0b00100, 0b00100, 0b00100, 0b01010, 0b10001],
        'Y' => [0b10001, 0b01010, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100],
        'Z' => [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b10000, 0b11111],
        '[' => [0b11100, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11100],
        '\\' => [0b10000, 0b01000, 0b00100, 0b00010, 0b00001, 0b00000, 0b00000],
        ']' => [0b11100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b11100],
        '^' => [0b00100, 0b01010, 0b10001, 0b00000, 0b00000, 0b00000, 0b00000],
        '_' => [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b11111],
        '`' => [0b10000, 0b01000, 0b00000, 0b00000, 0b00000, 0b00000, 0b00000],
        'a' => [0b00000, 0b00000, 0b01110, 0b00001, 0b01111, 0b10001, 0b01111],
        'b' => [0b10000, 0b10000, 0b11110, 0b10001, 0b10001, 0b10001, 0b11110],
        'c' => [0b00000, 0b00000, 0b01110, 0b10000, 0b10000, 0b10001, 0b01110],
        'd' => [0b00001, 0b00001, 0b01111, 0b10001, 0b10001, 0b10001, 0b01111],
        'e' => [0b00000, 0b00000, 0b01110, 0b10001, 0b11111, 0b10000, 0b01110],
        'f' => [0b00110, 0b01000, 0b11100, 0b01000, 0b01000, 0b01000, 0b01000],
        'g' => [0b00000, 0b00000, 0b01111, 0b10001, 0b01111, 0b00001, 0b01110],
        'h' => [0b10000, 0b10000, 0b11110, 0b10001, 0b10001, 0b10001, 0b10001],
        'i' => [0b01000, 0b00000, 0b01000, 0b01000, 0b01000, 0b01000, 0b01000],
        'j' => [0b00100, 0b00000, 0b00100, 0b00100, 0b00100, 0b10100, 0b01000],
        'k' => [0b10000, 0b10000, 0b10010, 0b10100, 0b11000, 0b10100, 0b10010],
        'l' => [0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b01000],
        'm' => [0b00000, 0b00000, 0b11010, 0b10101, 0b10101, 0b10101, 0b10001],
        'n' => [0b00000, 0b00000, 0b11110, 0b10001, 0b10001, 0b10001, 0b10001],
        'o' => [0b00000, 0b00000, 0b01110, 0b10001, 0b10001, 0b10001, 0b01110],
        'p' => [0b00000, 0b00000, 0b11110, 0b10001, 0b11110, 0b10000, 0b10000],
        'q' => [0b00000, 0b00000, 0b01111, 0b10001, 0b01111, 0b00001, 0b00001],
        'r' => [0b00000, 0b00000, 0b10110, 0b11001, 0b10000, 0b10000, 0b10000],
        's' => [0b00000, 0b00000, 0b01111, 0b10000, 0b01110, 0b00001, 0b11110],
        't' => [0b01000, 0b01000, 0b11100, 0b01000, 0b01000, 0b01000, 0b00110],
        'u' => [0b00000, 0b00000, 0b10001, 0b10001, 0b10001, 0b10001, 0b01111],
        'v' => [0b00000, 0b00000, 0b10001, 0b10001, 0b01010, 0b01010, 0b00100],
        'w' => [0b00000, 0b00000, 0b10001, 0b10101, 0b10101, 0b11011, 0b01010],
        'x' => [0b00000, 0b00000, 0b10001, 0b01010, 0b00100, 0b01010, 0b10001],
        'y' => [0b00000, 0b00000, 0b10001, 0b10001, 0b01111, 0b00001, 0b01110],
        'z' => [0b00000, 0b00000, 0b11111, 0b00010, 0b00100, 0b01000, 0b11111],
        '{' => [0b00110, 0b01000, 0b01000, 0b10000, 0b01000, 0b01000, 0b00110],
        '|' => [0b01000, 0b01000, 0b01000, 0b01000, 0b01000, 0b01000, 0b01000],
        '}' => [0b11000, 0b00100, 0b00100, 0b00010, 0b00100, 0b00100, 0b11000],
        '~' => [0b00000, 0b01001, 0b10110, 0b00000, 0b00000, 0b00000, 0b00000],
        _ => [0b01110, 0b10001, 0b00010, 0b00100, 0b00100, 0b00000, 0b00100],
    };

    public void Dispose() => _atlas.Dispose();
}
