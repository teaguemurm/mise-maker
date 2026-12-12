var captureViews = args.Any(a => a == "--capture-views");
using var game = new Hexbound.HexboundGame(captureViews);
game.Run();
