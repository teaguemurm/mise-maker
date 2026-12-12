using System.Text.Json;
using System.Text.Json.Serialization;

namespace Hexbound;

public sealed class BoardTileDef
{
    [JsonPropertyName("col")] public int Col { get; set; }
    [JsonPropertyName("row")] public int Row { get; set; }
    [JsonPropertyName("terrain")] public string Terrain { get; set; } = "stone";
    [JsonPropertyName("label")] public string? Label { get; set; }
    [JsonPropertyName("color")] public string? Color { get; set; }
}

public sealed class BoardEntityDef
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("kind")] public string Kind { get; set; } = "ally";
    [JsonPropertyName("label")] public string Label { get; set; } = "";
    [JsonPropertyName("col")] public int Col { get; set; }
    [JsonPropertyName("row")] public int Row { get; set; }
    [JsonPropertyName("color")] public string? Color { get; set; }
}

public sealed class BoardObjectiveDef
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("label")] public string Label { get; set; } = "";
    [JsonPropertyName("col")] public int Col { get; set; }
    [JsonPropertyName("row")] public int Row { get; set; }
}

public sealed class BoardDoc
{
    [JsonPropertyName("id")] public string Id { get; set; } = "bridge_ambush";
    [JsonPropertyName("name")] public string Name { get; set; } = "Bridge Ambush";
    [JsonPropertyName("gridType")] public string GridType { get; set; } = "hex";
    [JsonPropertyName("cols")] public int Cols { get; set; } = 9;
    [JsonPropertyName("rows")] public int Rows { get; set; } = 7;
    [JsonPropertyName("tiles")] public List<BoardTileDef> Tiles { get; set; } = [];
    [JsonPropertyName("entities")] public List<BoardEntityDef> Entities { get; set; } = [];
    [JsonPropertyName("objectives")] public List<BoardObjectiveDef> Objectives { get; set; } = [];
}

public sealed class UnitDef
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("faction")] public string Faction { get; set; } = "";
    [JsonPropertyName("hp")] public int Hp { get; set; }
    [JsonPropertyName("attack")] public int Attack { get; set; }
    [JsonPropertyName("move")] public int Move { get; set; } = 2;
    [JsonPropertyName("icon")] public string? Icon { get; set; }
}

public sealed class UnitsFile
{
    [JsonPropertyName("units")] public List<UnitDef> Units { get; set; } = [];
}

public sealed class CardDef
{
    [JsonPropertyName("id")] public string Id { get; set; } = "";
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("school")] public string School { get; set; } = "";
    [JsonPropertyName("cost")] public int Cost { get; set; }
    [JsonPropertyName("power")] public int Power { get; set; }
    [JsonPropertyName("icon")] public string? Icon { get; set; }
}

public sealed class CardsFile
{
    [JsonPropertyName("cards")] public List<CardDef> Cards { get; set; } = [];
}

public static class HexboundDataLoader
{
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNameCaseInsensitive = true,
    };

    public static string ResolveWorkspaceRoot()
    {
        var cur = Directory.GetCurrentDirectory();
        if (Directory.Exists(Path.Combine(cur, "data")) && Directory.Exists(Path.Combine(cur, "assets")))
            return cur;

        var probe = AppContext.BaseDirectory;
        for (var i = 0; i < 6; i++)
        {
            if (Directory.Exists(Path.Combine(probe, "data")) && Directory.Exists(Path.Combine(probe, "assets")))
                return probe;
            var parent = Directory.GetParent(probe);
            if (parent is null) break;
            probe = parent.FullName;
        }
        return cur;
    }

    public static BoardDoc LoadBoard(string root, string relPath)
    {
        var full = Path.Combine(root, "data", relPath);
        return JsonSerializer.Deserialize<BoardDoc>(File.ReadAllText(full), JsonOpts) ?? new BoardDoc();
    }

    public static UnitsFile LoadUnits(string root)
    {
        var full = Path.Combine(root, "data", "units.json");
        return JsonSerializer.Deserialize<UnitsFile>(File.ReadAllText(full), JsonOpts) ?? new UnitsFile();
    }

    public static CardsFile LoadCards(string root)
    {
        var full = Path.Combine(root, "data", "cards.json");
        return JsonSerializer.Deserialize<CardsFile>(File.ReadAllText(full), JsonOpts) ?? new CardsFile();
    }
}
