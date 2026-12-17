import { expect, test, type Page } from "@playwright/test";
import { TestEnvironment } from "./environment";
import { Mines } from "../src/games/mines/mines";
import { API_Connector } from "bc-bot/dist/apiConnector";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const environment = new TestEnvironment();

const ROOM_NAME = "Mines";

async function movePlayer(
    page: Page,
    connector: API_Connector,
    playerName: string,
    position: { X: number; Y: number },
): Promise<void> {
    // Send the client's map update directly to avoid waiting for walking animations.
    await page.evaluate(({ X, Y }) => {
        const game = globalThis as typeof globalThis & {
            Player: { MapData: { Pos: { X: number; Y: number } } };
            ServerSend: (type: string, data: unknown) => void;
        };
        game.Player.MapData.Pos = { X, Y };
        game.ServerSend("ChatRoomCharacterMapDataUpdate", game.Player.MapData);
    }, position);
    await expect
        .poll(
            () =>
                connector.chatRoom!.characters.find(
                    (character) => character.Name === playerName,
                )?.MapPos,
        )
        .toEqual(position);
}

test.describe("Mines bot", () => {
    let connector: API_Connector;
    let mines: Mines;
    let originalDirectory: string;
    let testDirectory: string;

    test.describe.configure({ mode: "serial" });

    test.beforeAll(async () => {
        originalDirectory = process.cwd();
        testDirectory = await mkdtemp(join(tmpdir(), "ropeybot-mines-e2e-"));
        process.chdir(testDirectory);
        await environment.start();
    });

    test.afterAll(async () => {
        try {
            await environment.stop();
        } finally {
            if (originalDirectory) process.chdir(originalDirectory);
            if (testDirectory) {
                await rm(testDirectory, { recursive: true, force: true });
            }
        }
    });

    test.afterEach(async ({}, testInfo) => {
        if (testInfo.status !== testInfo.expectedStatus) {
            await testInfo.attach("bot-logs", {
                body: environment.botLogs(),
                contentType: "text/plain",
            });
        }
    });

    test.beforeEach(async () => {
        connector = environment.makeConnector();
        await environment.botMakeRoom(connector, ROOM_NAME);

        mines = new Mines(connector);
        await mines.init();
    });

    test.afterEach(async () => {
        await mines.stop();
        connector.disconnect();
    });

    test("plays and wins a game", async ({ page }) => {
        await environment.loadClub(page);
        const player = await environment.getAccount();
        await environment.login(page, player);
        await environment.joinRoom(page, ROOM_NAME);

        await page.locator("#InputChat").fill("!start easy");
        await page.keyboard.press("Enter");

        await expect
            .poll(() =>
                page.evaluate(() => {
                    const game = globalThis as typeof globalThis & {
                        ChatRoomData?: {
                            Description?: string;
                            Name?: string;
                        };
                    };
                    return {
                        description: game.ChatRoomData?.Description,
                        name: game.ChatRoomData?.Name,
                    };
                }),
            )
            .toEqual({
                description: `${player.accountName} is playing!`,
                name: ROOM_NAME,
            });

        const { origin, size, minePositions } = mines.board;
        expect(size).toEqual({ width: 9, height: 9 });
        expect(minePositions).toHaveLength(10);
        const mineKeys = new Set(minePositions.map(({ X, Y }) => `${X},${Y}`));
        for (let y = origin.Y; y < origin.Y + size.height; y++) {
            for (let x = origin.X; x < origin.X + size.width; x++) {
                if (mineKeys.has(`${x},${y}`)) continue;
                if (
                    mines.board.revealedPositions.some(
                        (position) => position.X === x && position.Y === y,
                    )
                )
                    continue;

                await movePlayer(page, connector, player.accountName, {
                    X: x,
                    Y: y,
                });

                await page.locator("#InputChat").fill("!sweep");
                await page.keyboard.press("Enter");
                await expect
                    .poll(() =>
                        mines.board.revealedPositions.some(
                            (position) => position.X === x && position.Y === y,
                        ),
                    )
                    .toBe(true);
            }
        }

        await expect(page.getByRole("log")).toContainText(
            `Congratulations, ${player.accountName}! You swept the mines`,
        );
        const heldItem = () =>
            page.evaluate(() => {
                const game = globalThis as typeof globalThis & {
                    Player: unknown;
                    InventoryGet: (
                        player: unknown,
                        group: string,
                    ) => {
                        Asset: { Name: string };
                        Craft?: { Name?: string };
                    } | null;
                };
                const item = game.InventoryGet(game.Player, "ItemHandheld");
                return {
                    name: item?.Asset.Name,
                    craftName: item?.Craft?.Name,
                };
            });
        await expect.poll(heldItem).toEqual({
            name: "GiftBox",
            craftName: "Sweepymine Winner's Prize",
        });

        await page.locator("#InputChat").fill("!leaderboard easy");
        await page.keyboard.press("Enter");
        const playerNumber = connector.chatRoom!.characters.find(
            (character) => character.Name === player.accountName,
        )?.MemberNumber;
        expect(playerNumber).toBeDefined();
        const escapedName = player.accountName.replace(
            /[.*+?^${}()|[\]\\]/g,
            "\\$&",
        );
        const entry = `1\\. ${escapedName} / ${playerNumber} - (?:\\d+m )?\\d+\\.\\d+s`;
        await expect(page.getByRole("log")).toContainText(
            new RegExp(
                `easy leaderboard\\s*Today:\\s*${entry}\\s*All-time:\\s*${entry}`,
            ),
        );
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const game = globalThis as typeof globalThis & {
                        ChatRoomData?: { Description?: string };
                    };
                    return game.ChatRoomData?.Description;
                }),
            )
            .not.toBe(`${player.accountName} is playing!`);

        await page.locator("#InputChat").fill("!open");
        await page.keyboard.press("Enter");
        await expect.poll(heldItem, { timeout: 60_000 }).toEqual({
            name: expect.stringMatching(
                /^(BunPlush|Cat|Dog|DragonPlush|FoxPlush|Panda|Penguin|Unicorn|Chocolate|CandyCane|GrilledSausage|PetPotato|Karl|Wipes)$/,
            ),
            craftName: "Sweepymine Winner's Prize",
        });
    });

    test("applies the slime and latex outfit after sweeping a mine", async ({
        page,
    }) => {
        await environment.loadClub(page);
        const player = await environment.getAccount();
        await environment.login(page, player);
        await environment.joinRoom(page, ROOM_NAME);

        await page.locator("#InputChat").fill("!start easy");
        await page.keyboard.press("Enter");
        await expect.poll(() => mines.board.minePositions.length).toBe(10);
        await movePlayer(
            page,
            connector,
            player.accountName,
            mines.board.minePositions[0],
        );

        const items = (groups: string[]) =>
            page.evaluate((groups) => {
                const game = globalThis as typeof globalThis & {
                    Player: unknown;
                    InventoryGet: (
                        player: unknown,
                        group: string,
                    ) => {
                        Asset: { Name: string };
                        Craft?: { Name?: string };
                    } | null;
                };
                return Object.fromEntries(
                    groups.map((group) => {
                        const item = game.InventoryGet(game.Player, group);
                        return [
                            group,
                            item
                                ? {
                                      name: item.Asset.Name,
                                      craftName: item.Craft?.Name,
                                  }
                                : null,
                        ];
                    }),
                );
            }, groups);
        const slimeGroups = [
            "ItemBoots",
            "ItemFeet",
            "ItemLegs",
            "ItemArms",
            "ItemHood",
        ];

        await page.locator("#InputChat").fill("!sweep");
        await page.keyboard.press("Enter");
        await expect(page.getByRole("log")).toContainText("Boom!");
        await expect
            .poll(() => items(slimeGroups))
            .toEqual(
                Object.fromEntries(
                    slimeGroups.map((group) => [
                        group,
                        { name: "Slime", craftName: undefined },
                    ]),
                ),
            );

        await expect(page.getByRole("log")).toContainText(
            "Next player: Use !start",
        );
        const craftName = "Sweepymine Patented InstaDry Latex";
        await expect
            .poll(() =>
                items([
                    "Suit",
                    "SuitLower",
                    "ItemHands",
                    "ItemBoots",
                    "ItemHood",
                    "ItemArms",
                    "ItemLegs",
                    "ItemFeet",
                    "ItemMouth",
                    "ItemMouth2",
                    "ItemTorso2",
                ]),
            )
            .toEqual({
                Suit: { name: "LatexCatsuit", craftName: undefined },
                SuitLower: { name: "LatexCatsuit", craftName: undefined },
                ItemHands: { name: "LatexBondageMitts", craftName },
                ItemBoots: { name: "BalletHeels", craftName },
                ItemHood: { name: "DroneMask", craftName },
                ItemArms: { name: "ShinyStraitjacket", craftName },
                ItemLegs: null,
                ItemFeet: null,
                ItemMouth: { name: "LatexSheathGag", craftName },
                ItemMouth2: { name: "AOMGag", craftName },
                ItemTorso2: { name: "ClassicLatexCorset", craftName },
            });
    });
});
