using Xunit;

namespace Hexbound.Tests;

public class DataIntegrityTests
{
    private static string FindHexboundRoot()
    {
        var dir = AppContext.BaseDirectory;
        for (var i = 0; i < 8; i++)
        {
            if (File.Exists(Path.Combine(dir, "Hexbound.csproj"))) return dir;
            var parent = Directory.GetParent(dir);
            if (parent is null) break;
            dir = parent.FullName;
        }
        throw new DirectoryNotFoundException("Could not locate Hexbound.csproj");
    }

    [Fact]
    public void BoardsUnitsAndCardsParseAndReferenceValidAssets()
    {
        var root = FindHexboundRoot();
        var hexBoard = HexboundDataLoader.LoadBoard(root, "boards/bridge_ambush.json");
        var sqBoard = HexboundDataLoader.LoadBoard(root, "boards/vault_puzzle.json");
        Assert.Equal("hex", hexBoard.GridType);
        Assert.True(hexBoard.Entities.Count >= 4);
        Assert.Equal("square", sqBoard.GridType);
        Assert.True(sqBoard.Entities.Count >= 2);

        var units = HexboundDataLoader.LoadUnits(root);
        Assert.True(units.Units.Count >= 4);
        foreach (var u in units.Units)
        {
            Assert.False(string.IsNullOrWhiteSpace(u.Id));
            if (!string.IsNullOrWhiteSpace(u.Icon))
            {
                Assert.True(File.Exists(Path.Combine(root, "assets", u.Icon)), $"Missing unit icon: {u.Icon}");
            }
        }

        var cards = HexboundDataLoader.LoadCards(root);
        Assert.True(cards.Cards.Count >= 4);
        foreach (var c in cards.Cards)
        {
            Assert.False(string.IsNullOrWhiteSpace(c.Id));
            if (!string.IsNullOrWhiteSpace(c.Icon))
            {
                Assert.True(File.Exists(Path.Combine(root, "assets", c.Icon)), $"Missing card icon: {c.Icon}");
            }
        }

        var rules = HexboundDataLoader.LoadRules(root);
        Assert.Equal(4, rules.StartingEnergy);
        Assert.Equal(12, rules.TurnLimit);
        Assert.Equal(2, rules.BridgeDefenseBonus);
    }

    [Fact]
    public void TacticsEngineEnforcesTerrainMovementCardsAndObjectives()
    {
        var root = FindHexboundRoot();
        var hexBoard = HexboundDataLoader.LoadBoard(root, "boards/bridge_ambush.json");
        var units = HexboundDataLoader.LoadUnits(root).Units;
        var cards = HexboundDataLoader.LoadCards(root).Cards;
        var rules = HexboundDataLoader.LoadRules(root);

        var engine = new TacticsEngine();
        engine.Initialize(hexBoard, units, cards, rules);

        // Vanguard starts at (2, 3) with move 2 — can reach Stone Bridge (4, 3) but NOT water tiles (4, 2)
        var vanguard = engine.GetUnit("p_vanguard");
        Assert.NotNull(vanguard);
        var moves = engine.GetReachableMoves(vanguard!);
        Assert.Contains(new GridPos(4, 3), moves);
        Assert.DoesNotContain(new GridPos(4, 2), moves);

        // Casting Iron Aegis on Vanguard deducts energy and adds Shield
        var aegis = engine.Hand.First(c => c.Id == "iron_aegis");
        var shieldTargets = engine.GetCardTargets(vanguard!, aegis);
        Assert.Contains(new GridPos(vanguard!.Col, vanguard.Row), shieldTargets);
        var energyBefore = engine.Energy;
        engine.CastCard(vanguard, aegis, new GridPos(vanguard.Col, vanguard.Row));
        Assert.Equal(energyBefore - aegis.Cost, engine.Energy);
        Assert.True(vanguard.Shield > 0);

        // Vault Gambit: stepping onto the Vault Seal at (5, 2) triggers immediate Victory
        var sqBoard = HexboundDataLoader.LoadBoard(root, "boards/vault_puzzle.json");
        engine.Initialize(sqBoard, units, cards, rules);
        var skirmisher = engine.GetUnit("p_skirmisher");
        Assert.NotNull(skirmisher);
        // Pillars at (2, 1) are impassable
        Assert.False(engine.IsPassable(2, 1));
        engine.MoveUnit(skirmisher!, new GridPos(5, 2));
        Assert.Equal(MatchStatus.Victory, engine.Status);
    }
}
