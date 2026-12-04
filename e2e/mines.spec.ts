import { expect, test } from "@playwright/test";
import { PLAYER, ROOM_NAME, TestEnvironment } from "./environment";

const environment = new TestEnvironment();

test.describe("Mines bot", () => {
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

    test("starts a game from a browser room", async ({ page }) => {
        await page.addInitScript((serverUrl) => {
            window.addEventListener("load", () => {
                (
                    globalThis as typeof globalThis & {
                        CommonGetServer: () => string;
                    }
                ).CommonGetServer = () => serverUrl;
            });
        }, environment.serverUrl);

        await page.goto(environment.webUrl);
        expect(
            await page.evaluate(() => {
                const game = globalThis as typeof globalThis & {
                    CommonGetServer: () => string;
                };
                return game.CommonGetServer();
            }),
        ).toBe(environment.serverUrl);
        await page.locator("#InputName").fill(PLAYER.accountName);
        await page.locator("#InputPassword").fill(PLAYER.password);
        await page.locator("#login-login-button").click();

        await expect
            .poll(() =>
                page.evaluate(() => {
                    const game = globalThis as typeof globalThis & {
                        Player?: { MemberNumber?: number };
                    };
                    return game.Player?.MemberNumber;
                }),
            )
            .toBe(2);

        await page.evaluate((roomName) => {
            const game = globalThis as typeof globalThis & {
                ServerSend: (event: string, payload: { Name: string }) => void;
            };
            game.ServerSend("ChatRoomJoin", { Name: roomName });
        }, ROOM_NAME);

        await expect
            .poll(() =>
                page.evaluate(() => {
                    const game = globalThis as typeof globalThis & {
                        ChatRoomData?: { Name?: string };
                    };
                    return game.ChatRoomData?.Name;
                }),
            )
            .toBe(ROOM_NAME);

        await page.locator("#InputChat").fill("!start easy");
        await page.evaluate(() => {
            const game = globalThis as typeof globalThis & {
                ChatRoomSendChat: () => void;
            };
            game.ChatRoomSendChat();
        });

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
                description: `${PLAYER.name} is playing!`,
                name: ROOM_NAME,
            });
    });
});
