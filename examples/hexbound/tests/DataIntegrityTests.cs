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
    }
}
