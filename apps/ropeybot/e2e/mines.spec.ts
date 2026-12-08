import { expect, test } from "@playwright/test";
import { TestEnvironment } from "./environment";
import { Mines } from "../src/games/mines/mines";
import { API_Connector } from "bc-bot/dist/apiConnector";

const environment = new TestEnvironment();

const ROOM_NAME = "Mines";

test.describe("Mines bot", () => {
    let connector: API_Connector;
    let mines: Mines;

    test.describe.configure({ mode: "serial" });

    test.beforeAll(async () => {
        await environment.start();
    });

    test.afterAll(async () => {
        await environment.stop();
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

    test("starts a game from a browser room", async ({ page }) => {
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
    });
});
