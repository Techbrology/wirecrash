## This file is a TO-DO list for things that need to be done for the repo, and should be done if instructed by the user. Each item is numbered with a dot and space like this "1. Example" with what needs to be done, there is one empty line in beetween each one, when you complete one you move it under the "Completed" Section and remove it from the to-do section. You should then commit this file with the source files. If your an agent, check what model you are by reading opencode.jsonc or Claude's config or codex, and do tasks that are your level or easier. Use the TO-DO file for official, will be added features, use the issues tab for feature requests and bug reports. The ideas section is for stuff that may or may not get added and is for the far future. It should not be done autonomously unless directly asked, and it does not have the required details to be done without further instruction. Once ideas become fleshed out enough, they might be added to the to-do list or discarded altogether.

## TO-DO

1. Fix exhaust on new car models. Recently, A lot of new car models were added to the game, and on the old models, the sparks were coming out of the exhaust pipe, this was never added to the new car models. So the sparks just shoot out the trunk on the new car models, so look at the old car models for reference, and find the EXISTING exhaust pipes on the added cars, (not adding new ones) and making the sparks go from there. For cars that don't have exhaust pipes or it makes no scene to have the sparks fly from there (like if it was facing in front or was mounted above the car), simply leave it as is. Difficulty-Medium Recommended Deepseek V4.1 Flash 1214 Level Model or equivalent to accomplish this.

2. Add a turning radius setting in settings. You should be able to modify this value, higher makes cars make sharp turns, lower makes them not. Pretty self explanatory. Difficulty-Easy Recommended Recommended Qwen3.8 Flash Level Model or better to complete this.

3. Remove vibe coded and lazy looking UI, all the glowing letters, glowing hover effects look vibe coded, still have hover effects and glowing letters, just tone it down a bit. Difficulty-SuperEasy Recommended Qwen3.6-35B-A3B level Model to accomplish.

4. Add the ability to turn off Crash detection in settings. I notice every time you crash it gives a little thing like "Impact" or "Catastrophic", add a setting to disable this. Difficulty-Medium Recommended Mistal 5 Nano Level model or better.

5. We need to add a license to the project. This is only to be decided by techbrology himself and should not be done by any AI agent. Difficulty-Infinite

6. For some reason on the city map you can't see sidewalks that aren't close to you. That looks pretty stupid, and I don't think it helps that much with lag as much as it downgrades the quality. So I'd say we should probably remove that if it was intentional, or fix it if it was unintentional.

7. Another thing I noticed is that whenever you crash, it shakes the camera, and I like that, but when you clip into another car, either by using the weird physics engine or the enter exploit, then it plays the hit sound a bunch, which I like, but the camera shake is just way too overboard when it's executing a crash on, like, every tick. So I'd say it should only be able to do the camera shake so fast, and after, like, the third or fourth camera shake in a given second, then it should disable camera shaking until nothing has crashed for five or six seconds. This way your camera isn't just being vigorously shaken around.

8. Also, what is this random vibe coded text on the main menu, It's over here talking about some crap like every car is rigged like this and above the Wirecrash title it says like soft body wireframe simulator. That's just completely unnecessary text that we don't need that can be removed, and I would like it removed to clean up the main menu. I would also like the dark fade on the left side of the screen removed off the main menu.

9. Another thing I noticed is that on all the original cars they have real headlight physics where the headlights light up when you're braking, but on all the new cars that are added, that's not present. So whenever we're fixing the exhaust on the new models, let's also fix this.

10. Another thing on that same note along with the headlights and the exhaust is that the color change selector doesn't work on the new car model, so let's also fix that when we fix all the other new car models related things.

11. It also feels like the brakes are more of a drift button than actual brakes. They don't stop you enough to actually feel like brakes. So let's make the brakes quite a bit more powerful, so that it's more brake than just a drift button. You should still be able to drift with it though.

## Completed

So far we haven't completed anything. Remove this line once we've actually picked our butts up and done something.


## Ideas
1. I was thinking maybe we could add a compiled C or Rust dedicated server to run the game that computes the physics and streams it to the clients. And it could just be done over local IP address and not be something for online. This would be added alongside the current multiplayer modes, not overwriting the current ones.

2. I was also thinking we could add some ability to get out of your car, because currently you're just kind of locked inside the car, but I was thinking imagine if you could get out of your current car and walk around. That'd be pretty cool, but I think it'd be hard to implement, so I'll reserve this idea for the far future.

3. Another idea I had was the possibility of adding helicopters and various aerial vehicles that can fly, like airplanes and helicopters. I think this would be hard to implement, and we already do have a flying system, but it'd be a cool feature nonetheless.

4. I was also thinking we could probably rebuild the game in Godot or a compiled language instead of a web browser, and have it connect to the same Rust dedicated servers that we might add, and have it be cross-play with the web version. This would be extremely hard to implement, and probably isn't even possible with the current AI models that we have working on this project. But maybe in the far future, like 2028 or 2029, we could add this.

5. I also noticed that if you press enter mid-collision, your car blows up in this huge thing that's really satisfying to watch. I know it's technically a glitch and should be removed, but it's so fun to use, I think we might just call it a feature and call that a day. Whether we want to remove it or keep it is up to Techbrology.

6. I was also wondering if we could create a more depth .md file aside from agents.md to help with keeping track of what all the different files do. If we do end up splitting it into a bunch of different parts.

7. Currently, whenever I play the game, my graphics card is only a 50% usage. The game runs fine, but if we could squeeze some extra performance out of that, that'd be nice. But I'm also pretty sure this might be a browser limitation, which is why I'm marking this as an idea rather than a glitch. It's worth noting I have the 8GB RX 580.

8. We were also thinking about splitting the game up into many, many different files and privating the GitHub repository to sort of make it closed source and harder to clone. This probably won't happen unless the project moves extremely far with the coming months.

9. This might be hard to implement because it would increase the amount of load on the server having to serve out the files, and it would inflate the size of the repository, but I was wondering if we could get more textures throughout the maps. It feels like all the textures are just SVGs and sort of hallucinated, so I think it would be nice if we could get some actual textures that look good so it can match the textures on the cars.

10. Also, I'm pretty sure the specular and depth maps came with the original models. I'm not sure if that's implemented in the game, but if it's possible to implement and it isn't already implemented, then I think we should go do that.
