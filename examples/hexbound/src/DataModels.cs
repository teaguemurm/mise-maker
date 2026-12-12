using System.Globalization;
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
    [JsonPropertyName("role")] public string Role { get; set; } = "Fighter";
    [JsonPropertyName("cost")] public int Cost { get; set; } = 2;
    [JsonPropertyName("hp")] public int Hp { get; set; } = 24;
    [JsonPropertyName("attack")] public int Attack { get; set; } = 8;
    [JsonPropertyName("armor")] public int Armor { get; set; } = 1;
    [JsonPropertyName("move")] public int Move { get; set; } = 2;
    [JsonPropertyName("range")] public int Range { get; set; } = 1;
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
    [JsonPropertyName("rarity")] public string Rarity { get; set; } = "Common";
    [JsonPropertyName("cost")] public int Cost { get; set; }
    [JsonPropertyName("power")] public int Power { get; set; }
    [JsonPropertyName("range")] public int Range { get; set; } = 2;
    [JsonPropertyName("cooldown")] public int Cooldown { get; set; } = 1;
    [JsonPropertyName("icon")] public string? Icon { get; set; }
    [JsonPropertyName("note")] public string? Note { get; set; }
}

public sealed class CardsFile
{
    [JsonPropertyName("cards")] public List<CardDef> Cards { get; set; } = [];
}

public sealed class RulesConfig
{
    public int StartingEnergy { get; set; } = 4;
    public int EnergyPerTurn { get; set; } = 3;
    public int HandSize { get; set; } = 4;
    public int TurnLimit { get; set; } = 12;
    public int BridgeDefenseBonus { get; set; } = 2;
    public int ForestEvasionPct { get; set; } = 15;
    public double AiAggression { get; set; } = 0.65;
    public double FocusLowHpWeight { get; set; } = 1.4;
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

    public static RulesConfig LoadRules(string root)
    {
        var cfg = new RulesConfig();
        var full = Path.Combine(root, "data", "rules.toml");
        if (!File.Exists(full)) return cfg;

        foreach (var rawLine in File.ReadAllLines(full))
        {
            var line = rawLine.Split('#')[0].Trim();
            if (line.Length == 0 || line.StartsWith('[')) continue;
            var eq = line.IndexOf('=');
            if (eq <= 0) continue;
            var key = line[..eq].Trim();
            var val = line[(eq + 1)..].Trim();

            switch (key)
            {
                case "starting_energy" when int.TryParse(val, out var v): cfg.StartingEnergy = v; break;
                case "energy_per_turn" when int.TryParse(val, out var v): cfg.EnergyPerTurn = v; break;
                case "hand_size" when int.TryParse(val, out var v): cfg.HandSize = v; break;
                case "turn_limit" when int.TryParse(val, out var v): cfg.TurnLimit = v; break;
                case "bridge_defense_bonus" when int.TryParse(val, out var v): cfg.BridgeDefenseBonus = v; break;
                case "forest_evasion_pct" when int.TryParse(val, out var v): cfg.ForestEvasionPct = v; break;
                case "aggression" when double.TryParse(val, CultureInfo.InvariantCulture, out var d): cfg.AiAggression = d; break;
                case "focus_low_hp_weight" when double.TryParse(val, CultureInfo.InvariantCulture, out var d): cfg.FocusLowHpWeight = d; break;
            }
        }
        return cfg;
    }
}
