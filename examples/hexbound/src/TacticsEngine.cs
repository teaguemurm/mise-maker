namespace Hexbound;

public sealed record GridPos(int Col, int Row);

public enum MatchStatus
{
    Playing,
    Victory,
    Defeat,
}

public sealed class UnitState
{
    public string Id { get; init; } = "";
    public string DefId { get; init; } = "";
    public string Kind { get; init; } = "ally"; // "ally" or "enemy"
    public string Name { get; init; } = "";
    public string Role { get; init; } = "Fighter";
    public string Faction { get; init; } = "";
    public string IconKey { get; init; } = "units/vanguard.png";
    public string ColorHex { get; init; } = "#f0b429";
    public int Col { get; set; }
    public int Row { get; set; }
    public int MaxHp { get; init; }
    public int Hp { get; set; }
    public int Shield { get; set; }
    public int Attack { get; init; }
    public int Armor { get; init; }
    public int MoveRange { get; init; }
    public int AttackRange { get; init; }
    public bool HasMoved { get; set; }
    public bool HasActed { get; set; }

    public bool Alive => Hp > 0;
    public bool IsAlly => Kind == "ally";
}

public sealed record TacticalEvent(
    string Kind, // "move", "attack", "spell", "shield", "dash", "hazard", "rune", "defeat_unit", "objective"
    string ActorId,
    string? TargetId,
    GridPos From,
    GridPos To,
    int Amount,
    string Label,
    string School = ""
);

public sealed class TacticsEngine
{
    public BoardDoc Board { get; private set; } = new();
    public RulesConfig Rules { get; private set; } = new();
    public List<UnitState> Units { get; } = [];
    public List<CardDef> Hand { get; } = [];
    public Dictionary<GridPos, BoardTileDef> TileMap { get; } = [];

    public int TurnNumber { get; private set; } = 1;
    public int Energy { get; private set; } = 4;
    public int MaxEnergy { get; private set; } = 4;
    public int BridgeHoldTurns { get; private set; }
    public int BridgeHoldGoal => Board.Id == "bridge_ambush" ? 2 : 1;
    public bool RuneClaimedThisTurn { get; private set; }
    public int EnemiesDefeated { get; private set; }
    public MatchStatus Status { get; private set; } = MatchStatus.Playing;
    public string StatusSummary { get; private set; } = "";

    public void Initialize(BoardDoc board, IReadOnlyList<UnitDef> unitDefs, IReadOnlyList<CardDef> allCards, RulesConfig rules)
    {
        Board = board;
        Rules = rules;
        Units.Clear();
        Hand.Clear();
        TileMap.Clear();

        foreach (var tile in board.Tiles)
        {
            TileMap[new GridPos(tile.Col, tile.Row)] = tile;
        }

        var unitById = unitDefs.ToDictionary(u => u.Id, StringComparer.OrdinalIgnoreCase);
        foreach (var ent in board.Entities)
        {
            var def = ResolveUnitDef(ent, unitById);
            Units.Add(new UnitState
            {
                Id = ent.Id,
                DefId = def.Id,
                Kind = ent.Kind,
                Name = string.IsNullOrWhiteSpace(ent.Label) ? def.Name : ent.Label,
                Role = def.Role,
                Faction = def.Faction,
                IconKey = !string.IsNullOrWhiteSpace(def.Icon) ? def.Icon! : GuessIcon(ent.Id),
                ColorHex = ent.Color ?? (ent.Kind == "ally" ? "#58d1eb" : "#f85149"),
                Col = ent.Col,
                Row = ent.Row,
                MaxHp = def.Hp,
                Hp = def.Hp,
                Shield = 0,
                Attack = def.Attack,
                Armor = def.Armor,
                MoveRange = Math.Max(1, def.Move),
                AttackRange = Math.Max(1, def.Range),
                HasMoved = false,
                HasActed = false,
            });
        }

        // Build a balanced 4-card starting tactical hand featuring all 3 schools
        var preferredIds = new[] { "ember_lance", "iron_aegis", "gale_step", "flare_spark" };
        foreach (var pid in preferredIds)
        {
            var found = allCards.FirstOrDefault(c => c.Id.Equals(pid, StringComparison.OrdinalIgnoreCase));
            if (found is not null) Hand.Add(found);
        }
        foreach (var c in allCards)
        {
            if (Hand.Count >= 4) break;
            if (Hand.All(h => h.Id != c.Id)) Hand.Add(c);
        }

        TurnNumber = 1;
        MaxEnergy = Math.Max(4, rules.StartingEnergy);
        Energy = rules.StartingEnergy;
        BridgeHoldTurns = 0;
        RuneClaimedThisTurn = false;
        EnemiesDefeated = 0;
        Status = MatchStatus.Playing;
        StatusSummary = "";
    }

    private static UnitDef ResolveUnitDef(BoardEntityDef ent, Dictionary<string, UnitDef> defs)
    {
        var id = ent.Id.ToLowerInvariant();
        if (id.Contains("vanguard") && defs.TryGetValue("vanguard", out var v)) return v;
        if (id.Contains("arcanist") && defs.TryGetValue("arcanist", out var a)) return a;
        if (id.Contains("skirmisher") && defs.TryGetValue("skirmisher", out var s)) return s;
        if (id.Contains("halberd") && defs.TryGetValue("iron_halberd", out var h)) return h;
        if (id.Contains("crossbow") && defs.TryGetValue("ash_crossbow", out var c)) return c;
        if (id.Contains("raider") && defs.TryGetValue("dusk_raider", out var r)) return r;
        return defs.Values.FirstOrDefault() ?? new UnitDef { Id = ent.Id, Name = ent.Label };
    }

    private static string GuessIcon(string id)
    {
        if (id.Contains("arcanist", StringComparison.OrdinalIgnoreCase) || id.Contains("crossbow", StringComparison.OrdinalIgnoreCase))
            return "units/arcanist.png";
        if (id.Contains("skirmisher", StringComparison.OrdinalIgnoreCase) || id.Contains("raider", StringComparison.OrdinalIgnoreCase))
            return "units/skirmisher.png";
        return "units/vanguard.png";
    }

    public bool InBounds(int col, int row) => col >= 0 && col < Board.Cols && row >= 0 && row < Board.Rows;

    public string GetTerrain(int col, int row)
        => TileMap.TryGetValue(new GridPos(col, row), out var tile) ? tile.Terrain.ToLowerInvariant() : "stone";

    public string GetTerrainLabel(int col, int row)
    {
        if (TileMap.TryGetValue(new GridPos(col, row), out var tile) && !string.IsNullOrWhiteSpace(tile.Label))
            return tile.Label!;
        return "Stone Flagstone";
    }

    public string GetTerrainEffectText(int col, int row) => GetTerrain(col, row) switch
    {
        "water" => "Impassable deep river",
        "pillar" => "Impassable obsidian obstacle",
        "bridge" => $"+{Rules.BridgeDefenseBonus} DEF · Strategic objective",
        "forest" => "+1 DEF cover & stealth",
        "highground" => "+2 ATK vantage bonus",
        "rune" => "Step here for +1 Energy (1/turn)",
        "hazard" => "Deals 4 fire DMG on entry",
        _ => "Open ground (no modifier)",
    };

    public bool IsPassable(int col, int row)
    {
        if (!InBounds(col, row)) return false;
        var terrain = GetTerrain(col, row);
        return terrain is not ("water" or "pillar");
    }

    public UnitState? GetUnitAt(int col, int row) => Units.FirstOrDefault(u => u.Alive && u.Col == col && u.Row == row);

    public UnitState? GetUnit(string? id) => string.IsNullOrEmpty(id) ? null : Units.FirstOrDefault(u => u.Alive && u.Id == id);

    public IEnumerable<GridPos> GetNeighbors(int col, int row)
    {
        if (Board.GridType == "square")
        {
            var sq = new[] { (1, 0), (-1, 0), (0, 1), (0, -1) };
            foreach (var (dc, dr) in sq)
            {
                if (InBounds(col + dc, row + dr)) yield return new GridPos(col + dc, row + dr);
            }
            yield break;
        }

        // Odd-r offset pointy-top hex neighbors
        var offsets = (row & 1) == 1
            ? new[] { (1, 0), (-1, 0), (0, -1), (1, -1), (0, 1), (1, 1) }
            : new[] { (1, 0), (-1, 0), (-1, -1), (0, -1), (-1, 1), (0, 1) };

        foreach (var (dc, dr) in offsets)
        {
            if (InBounds(col + dc, row + dr)) yield return new GridPos(col + dc, row + dr);
        }
    }

    public int GridDistance(GridPos a, GridPos b)
    {
        if (Board.GridType == "square")
        {
            return Math.Abs(a.Col - b.Col) + Math.Abs(a.Row - b.Row);
        }

        // Convert odd-r offset to cube coords for exact hex distance
        static (int x, int y, int z) ToCube(GridPos p)
        {
            var x = p.Col - ((p.Row - (p.Row & 1)) / 2);
            var z = p.Row;
            var y = -x - z;
            return (x, y, z);
        }

        var ca = ToCube(a);
        var cb = ToCube(b);
        return Math.Max(Math.Abs(ca.x - cb.x), Math.Max(Math.Abs(ca.y - cb.y), Math.Abs(ca.z - cb.z)));
    }

    public HashSet<GridPos> GetReachableMoves(UnitState unit)
    {
        var result = new HashSet<GridPos>();
        if (!unit.Alive || unit.HasMoved) return result;

        var start = new GridPos(unit.Col, unit.Row);
        var dist = new Dictionary<GridPos, int> { [start] = 0 };
        var queue = new Queue<GridPos>();
        queue.Enqueue(start);

        while (queue.Count > 0)
        {
            var cur = queue.Dequeue();
            var d = dist[cur];
            if (d >= unit.MoveRange) continue;

            foreach (var nxt in GetNeighbors(cur.Col, cur.Row))
            {
                if (!IsPassable(nxt.Col, nxt.Row)) continue;
                var occ = GetUnitAt(nxt.Col, nxt.Row);
                // Allies can pass through allies, but cannot end on them; enemies block completely
                if (occ is not null && occ.Kind != unit.Kind) continue;

                var nd = d + 1;
                if (!dist.TryGetValue(nxt, out var old) || nd < old)
                {
                    dist[nxt] = nd;
                    queue.Enqueue(nxt);
                    if (occ is null) result.Add(nxt);
                }
            }
        }

        return result;
    }

    public HashSet<GridPos> GetBasicAttackTargets(UnitState unit)
    {
        var result = new HashSet<GridPos>();
        if (!unit.Alive || unit.HasActed) return result;

        var origin = new GridPos(unit.Col, unit.Row);
        foreach (var other in Units)
        {
            if (!other.Alive || other.Kind == unit.Kind) continue;
            var pos = new GridPos(other.Col, other.Row);
            if (GridDistance(origin, pos) <= unit.AttackRange)
            {
                result.Add(pos);
            }
        }
        return result;
    }

    public HashSet<GridPos> GetCardTargets(UnitState caster, CardDef card)
    {
        var result = new HashSet<GridPos>();
        if (!caster.Alive || !caster.IsAlly || caster.HasActed || Energy < card.Cost) return result;

        var origin = new GridPos(caster.Col, caster.Row);
        var school = card.School.ToLowerInvariant();

        if (school == "pyre")
        {
            foreach (var enemy in Units.Where(u => u.Alive && !u.IsAlly))
            {
                var p = new GridPos(enemy.Col, enemy.Row);
                if (GridDistance(origin, p) <= card.Range) result.Add(p);
            }
        }
        else if (school == "bastion")
        {
            foreach (var ally in Units.Where(u => u.Alive && u.IsAlly))
            {
                var p = new GridPos(ally.Col, ally.Row);
                if (GridDistance(origin, p) <= card.Range) result.Add(p);
            }
        }
        else if (school == "gale")
        {
            for (var r = 0; r < Board.Rows; r++)
            {
                for (var c = 0; c < Board.Cols; c++)
                {
                    var p = new GridPos(c, r);
                    if (p == origin) continue;
                    if (!IsPassable(c, r) || GetUnitAt(c, r) is not null) continue;
                    if (GridDistance(origin, p) <= card.Range) result.Add(p);
                }
            }
        }

        return result;
    }

    public int EstimateAttackDamage(UnitState attacker, UnitState defender, int? basePowerOverride = null)
    {
        var atk = basePowerOverride ?? attacker.Attack;
        if (GetTerrain(attacker.Col, attacker.Row) == "highground") atk += 2;

        var def = defender.Armor;
        var defTerrain = GetTerrain(defender.Col, defender.Row);
        if (defTerrain == "bridge") def += Rules.BridgeDefenseBonus;
        else if (defTerrain == "forest") def += 1;

        return Math.Max(2, atk - def);
    }

    public static int ComputeBastionShield(CardDef card) => Math.Max(5, (card.Power / 2) + 3);

    public static int ComputeGaleSplash(CardDef card) => Math.Max(3, card.Power / 2);

    public static string DescribeCardShort(CardDef card) => card.School.ToLowerInvariant() switch
    {
        "pyre" => $"DMG {card.Power} · RNG {card.Range}",
        "bastion" => $"+{ComputeBastionShield(card)} SHD · RNG {card.Range}",
        "gale" => $"DASH {card.Range} · {ComputeGaleSplash(card)} AOE",
        _ => $"PWR {card.Power} · RNG {card.Range}",
    };

    public static string DescribeCardLong(CardDef card) => card.School.ToLowerInvariant() switch
    {
        "pyre" => $"Deal {card.Power} fire damage to an enemy within range {card.Range}.",
        "bastion" => $"Grant +{ComputeBastionShield(card)} Shield to an ally (or self) within range {card.Range}.",
        "gale" => $"Dash up to {card.Range} tiles and deal {ComputeGaleSplash(card)} wind damage to adjacent foes.",
        _ => $"Cast {card.Name} (Power {card.Power}, Range {card.Range}).",
    };

    public List<TacticalEvent> MoveUnit(UnitState unit, GridPos dest)
    {
        var events = new List<TacticalEvent>();
        if (Status != MatchStatus.Playing || !unit.Alive) return events;

        var from = new GridPos(unit.Col, unit.Row);
        unit.Col = dest.Col;
        unit.Row = dest.Row;
        unit.HasMoved = true;
        events.Add(new TacticalEvent("move", unit.Id, null, from, dest, 0, $"{unit.Name} moved"));

        var terrain = GetTerrain(dest.Col, dest.Row);
        if (terrain == "rune" && unit.IsAlly && !RuneClaimedThisTurn)
        {
            RuneClaimedThisTurn = true;
            Energy = Math.Min(MaxEnergy + 2, Energy + 1);
            events.Add(new TacticalEvent("rune", unit.Id, unit.Id, dest, dest, 1, "+1 ENERGY"));
        }
        else if (terrain == "hazard")
        {
            ApplyDamage(unit, 4, out var dealt);
            events.Add(new TacticalEvent("hazard", unit.Id, unit.Id, dest, dest, dealt, $"-{dealt} BURN"));
            if (!unit.Alive)
            {
                if (!unit.IsAlly) EnemiesDefeated++;
                events.Add(new TacticalEvent("defeat_unit", unit.Id, unit.Id, dest, dest, 0, $"{unit.Name} fell!"));
            }
        }

        CheckImmediateVictory(events);
        return events;
    }

    public List<TacticalEvent> PerformBasicAttack(UnitState attacker, UnitState defender)
    {
        var events = new List<TacticalEvent>();
        if (Status != MatchStatus.Playing || !attacker.Alive || !defender.Alive) return events;

        var dmg = EstimateAttackDamage(attacker, defender);
        ApplyDamage(defender, dmg, out var dealt);
        attacker.HasActed = true;
        attacker.HasMoved = true; // Attacking ends this unit's turn

        var from = new GridPos(attacker.Col, attacker.Row);
        var to = new GridPos(defender.Col, defender.Row);
        events.Add(new TacticalEvent("attack", attacker.Id, defender.Id, from, to, dealt, $"-{dealt}"));

        if (!defender.Alive)
        {
            if (!defender.IsAlly) EnemiesDefeated++;
            events.Add(new TacticalEvent("defeat_unit", attacker.Id, defender.Id, from, to, 0, $"{defender.Name} defeated!"));
        }

        CheckImmediateVictory(events);
        return events;
    }

    public List<TacticalEvent> CastCard(UnitState caster, CardDef card, GridPos targetPos)
    {
        var events = new List<TacticalEvent>();
        if (Status != MatchStatus.Playing || !caster.Alive || Energy < card.Cost) return events;

        var from = new GridPos(caster.Col, caster.Row);
        var school = card.School.ToLowerInvariant();
        Energy -= card.Cost;
        caster.HasActed = true;

        if (school == "pyre")
        {
            var defender = GetUnitAt(targetPos.Col, targetPos.Row);
            if (defender is not null && !defender.IsAlly)
            {
                var dmg = EstimateAttackDamage(caster, defender, card.Power);
                ApplyDamage(defender, dmg, out var dealt);
                events.Add(new TacticalEvent("spell", caster.Id, defender.Id, from, targetPos, dealt, $"-{dealt}", "pyre"));
                if (!defender.Alive)
                {
                    EnemiesDefeated++;
                    events.Add(new TacticalEvent("defeat_unit", caster.Id, defender.Id, from, targetPos, 0, $"{defender.Name} defeated!", "pyre"));
                }
            }
        }
        else if (school == "bastion")
        {
            var ally = GetUnitAt(targetPos.Col, targetPos.Row);
            if (ally is not null && ally.IsAlly)
            {
                var shieldGain = ComputeBastionShield(card);
                ally.Shield += shieldGain;
                events.Add(new TacticalEvent("shield", caster.Id, ally.Id, from, targetPos, shieldGain, $"+{shieldGain} SHD", "bastion"));
            }
        }
        else if (school == "gale")
        {
            caster.Col = targetPos.Col;
            caster.Row = targetPos.Row;
            events.Add(new TacticalEvent("dash", caster.Id, null, from, targetPos, 0, "GALE STEP", "gale"));

            var terrain = GetTerrain(targetPos.Col, targetPos.Row);
            if (terrain == "rune" && !RuneClaimedThisTurn)
            {
                RuneClaimedThisTurn = true;
                Energy = Math.Min(MaxEnergy + 2, Energy + 1);
                events.Add(new TacticalEvent("rune", caster.Id, caster.Id, targetPos, targetPos, 1, "+1 ENERGY", "gale"));
            }

            var splash = ComputeGaleSplash(card);
            foreach (var nbr in GetNeighbors(targetPos.Col, targetPos.Row))
            {
                var foe = GetUnitAt(nbr.Col, nbr.Row);
                if (foe is not null && !foe.IsAlly)
                {
                    ApplyDamage(foe, splash, out var dealt);
                    events.Add(new TacticalEvent("spell", caster.Id, foe.Id, targetPos, nbr, dealt, $"-{dealt}", "gale"));
                    if (!foe.Alive)
                    {
                        EnemiesDefeated++;
                        events.Add(new TacticalEvent("defeat_unit", caster.Id, foe.Id, targetPos, nbr, 0, $"{foe.Name} defeated!", "gale"));
                    }
                }
            }
        }

        CheckImmediateVictory(events);
        return events;
    }

    /// <summary>
    /// Computes enemy AI actions for one enemy unit at a time so the UI can animate beats cleanly.
    /// </summary>
    public List<TacticalEvent> StepSingleEnemyAi(UnitState enemy)
    {
        var events = new List<TacticalEvent>();
        if (Status != MatchStatus.Playing || !enemy.Alive || enemy.IsAlly) return events;

        var allies = Units.Where(u => u.Alive && u.IsAlly).ToList();
        if (allies.Count == 0) return events;

        // Score target allies using distance and focus_low_hp_weight
        UnitState PickPreferredTarget(GridPos fromPos)
        {
            return allies
                .OrderByDescending(a =>
                {
                    var d = GridDistance(fromPos, new GridPos(a.Col, a.Row));
                    var lowHpRatio = 1.0 - (a.Hp / (double)Math.Max(1, a.MaxHp));
                    var inRangeBonus = d <= enemy.AttackRange ? 5.0 : 0.0;
                    return inRangeBonus + lowHpRatio * Rules.FocusLowHpWeight * 3.0 - d * 0.9;
                })
                .First();
        }

        var origin = new GridPos(enemy.Col, enemy.Row);
        var bestTarget = PickPreferredTarget(origin);

        // If not in attack range, step closer using BFS reachable tiles
        if (GridDistance(origin, new GridPos(bestTarget.Col, bestTarget.Row)) > enemy.AttackRange)
        {
            var moves = GetReachableMoves(enemy);
            if (moves.Count > 0)
            {
                var goalPos = new GridPos(bestTarget.Col, bestTarget.Row);
                var bestStep = moves
                    .OrderBy(m =>
                    {
                        var d = GridDistance(m, goalPos);
                        var hazardPenalty = GetTerrain(m.Col, m.Row) == "hazard" ? 6 : 0;
                        var bridgeBonus = GetTerrain(m.Col, m.Row) == "bridge" ? -1 : 0;
                        return d * 10 + hazardPenalty + bridgeBonus;
                    })
                    .First();

                if (GridDistance(bestStep, goalPos) < GridDistance(origin, goalPos))
                {
                    events.AddRange(MoveUnit(enemy, bestStep));
                }
            }
        }

        if (!enemy.Alive || Status != MatchStatus.Playing) return events;

        // Re-check for attackable ally from new position
        var curPos = new GridPos(enemy.Col, enemy.Row);
        var attackable = allies
            .Where(a => a.Alive && GridDistance(curPos, new GridPos(a.Col, a.Row)) <= enemy.AttackRange)
            .OrderByDescending(a => (1.0 - a.Hp / (double)Math.Max(1, a.MaxHp)) * Rules.FocusLowHpWeight)
            .FirstOrDefault();

        if (attackable is not null)
        {
            events.AddRange(PerformBasicAttack(enemy, attackable));
        }

        return events;
    }

    public List<TacticalEvent> BeginNextPlayerTurn()
    {
        var events = new List<TacticalEvent>();
        if (Status != MatchStatus.Playing) return events;

        TurnNumber++;
        RuneClaimedThisTurn = false;
        Energy = Math.Min(MaxEnergy, Energy + Rules.EnergyPerTurn);

        foreach (var u in Units.Where(u => u.Alive))
        {
            u.HasMoved = false;
            u.HasActed = false;
            // Decay half of shield at start of new round so Bastion stays tactical
            if (u.IsAlly && u.Shield > 0) u.Shield = u.Shield / 2;
        }

        // Check objective hold at start of player turn (bridge ambush)
        if (Board.Id == "bridge_ambush" && Board.Objectives.Count > 0)
        {
            var obj = Board.Objectives[0];
            var holder = GetUnitAt(obj.Col, obj.Row);
            if (holder is not null && holder.IsAlly)
            {
                BridgeHoldTurns++;
                events.Add(new TacticalEvent("objective", holder.Id, null, new GridPos(obj.Col, obj.Row), new GridPos(obj.Col, obj.Row), BridgeHoldTurns, $"BRIDGE HELD {BridgeHoldTurns}/{BridgeHoldGoal}"));
                if (BridgeHoldTurns >= BridgeHoldGoal)
                {
                    Status = MatchStatus.Victory;
                    StatusSummary = $"Stone Bridge held for {BridgeHoldGoal} turns! Ironveil ambush broken.";
                    return events;
                }
            }
            else
            {
                BridgeHoldTurns = 0;
            }
        }

        if (TurnNumber > Rules.TurnLimit)
        {
            Status = MatchStatus.Defeat;
            StatusSummary = $"Turn limit ({Rules.TurnLimit}) reached before securing the objective.";
        }

        return events;
    }

    private void CheckImmediateVictory(List<TacticalEvent> events)
    {
        if (Status != MatchStatus.Playing) return;

        var anyEnemies = Units.Any(u => u.Alive && !u.IsAlly);
        var anyAllies = Units.Any(u => u.Alive && u.IsAlly);

        if (!anyAllies)
        {
            Status = MatchStatus.Defeat;
            StatusSummary = "All Sunward allies fell in battle.";
            return;
        }

        if (!anyEnemies)
        {
            Status = MatchStatus.Victory;
            StatusSummary = "All enemy forces routed! Board secured.";
            return;
        }

        // Vault Gambit: stepping onto the Vault Seal wins immediately!
        if (Board.Id == "vault_puzzle" && Board.Objectives.Count > 0)
        {
            var obj = Board.Objectives[0];
            var holder = GetUnitAt(obj.Col, obj.Row);
            if (holder is not null && holder.IsAlly)
            {
                BridgeHoldTurns = 1;
                Status = MatchStatus.Victory;
                StatusSummary = $"{holder.Name} claimed the Vault Seal!";
                events.Add(new TacticalEvent("objective", holder.Id, null, new GridPos(obj.Col, obj.Row), new GridPos(obj.Col, obj.Row), 1, "VAULT SEAL CLAIMED!"));
            }
        }
    }

    private static void ApplyDamage(UnitState target, int rawDamage, out int totalApplied)
    {
        totalApplied = Math.Max(0, rawDamage);
        var rem = totalApplied;
        if (target.Shield > 0)
        {
            var absorbed = Math.Min(target.Shield, rem);
            target.Shield -= absorbed;
            rem -= absorbed;
        }
        if (rem > 0)
        {
            target.Hp = Math.Max(0, target.Hp - rem);
        }
    }

    public string GetObjectiveBannerText()
    {
        if (Board.Id == "bridge_ambush")
        {
            var obj = Board.Objectives.FirstOrDefault();
            var holding = obj is not null && GetUnitAt(obj.Col, obj.Row)?.IsAlly == true;
            return holding
                ? $"GOAL: Hold Stone Bridge ({BridgeHoldTurns}/{BridgeHoldGoal} turns - HOLDING) or Defeat All Foes"
                : $"GOAL: Hold Stone Bridge ({BridgeHoldTurns}/{BridgeHoldGoal} turns) or Defeat All Foes";
        }
        return "GOAL: Step onto the Vault Seal or Defeat the Vault Warden";
    }
}
