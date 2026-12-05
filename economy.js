

const PREFIX = "§b§l☁ BANK §8» §r";
const ERR = PREFIX + "§c✖ ";
const OK  = PREFIX + "§a✔ ";
const TAG_COMPOUND = 10;

const TAU_TICKS = 3 * 24 * 60 * 60 * 20;
const SCALE     = 640;
const SPREAD    = 0.05;
const MIN_MULT  = 0.25;
const MAX_MULT  = 4;
const MAX_MARKET_TRADE = Math.floor(SCALE * Math.log((1 + SPREAD) / (1 - SPREAD)));

function initServerPlayer(ctx){
	let player = ctx.source.player;
	if (!player) return {};

	return { server: ctx.source.server, player: player };
}

function toBool(v){
	return String(v) === "true";
}

function isDynamicPricing(server){
	return server.persistentData.getBoolean("dynamic_pricing");
}

function setDynamicPricing(server, enabled){
	server.persistentData.putBoolean("dynamic_pricing", enabled);
}

// market: { "itemId": { price, net, lastUpdate, buys, sells, priceCanChange }, ... }

function newEntry(ex, key, price, canChange){
	let entry = ex.getCompound(key);
	entry.putInt("price", price);
	entry.putBoolean("priceCanChange", !!canChange);
	entry.putDouble("net", 0);
	entry.putLong("lastUpdate", 0);
	entry.putInt("buys", 0);
	entry.putInt("sells", 0);
	ex.put(key, entry);
	return entry;
}

function getExchange(server){
	const data = server.persistentData;
	let ex = data.getCompound("market");

	if (ex.isEmpty()) {
		newEntry(ex, "minecraft:diamond", 100, false);
	}

	data.put("market", ex);

	return ex;
}

function getEntry(server, key){
	let ex = getExchange(server);
	if (!ex.contains(key, TAG_COMPOUND)) return null;

	return ex.getCompound(key);
}

function setPrice(server, key, newPrice, canChange){
	if (newPrice <= 0) return 0;

	let entry = getEntry(server, key);
	if (entry) {
		entry.putInt("price", newPrice);
		entry.putBoolean("priceCanChange", !!canChange);
	}
	else newEntry(getExchange(server), key, newPrice, canChange);

	return 1;
}

function removePrice(server, key){
	let ex = getExchange(server);
	if (!ex.contains(key)) return 0;

	ex.remove(key);

	return 1;
}

function gameTime(server){
	let level = server.overworld();
	let t = level.gameTime;
	if (t == null) t = level.levelData.gameTime;
	return Number(t);
}

function decayedNet(entry, now){
	let dt = Math.max(0, now - Number(entry.getLong("lastUpdate")));
	return entry.getDouble("net") * Math.exp(-dt / TAU_TICKS);
}

function isMarketPriced(server, entry){
	return isDynamicPricing(server) && entry.getBoolean("priceCanChange");
}

function unitPrice(server, entry, buying){
	let base = entry.getInt("price");
	if (!isMarketPriced(server, entry)) return base;

	let mult = Math.min(MAX_MULT, Math.max(MIN_MULT, Math.exp(decayedNet(entry, gameTime(server)) / SCALE)));

	return buying
		? Math.max(1, Math.ceil(base * mult * (1 + SPREAD)))
		: Math.max(1, Math.floor(base * mult * (1 - SPREAD)));
}

function recordTrade(server, entry, delta){
	if (delta > 0) entry.putInt("buys", entry.getInt("buys") + delta);
	else entry.putInt("sells", entry.getInt("sells") - delta);

	if (!entry.getBoolean("priceCanChange")) return;

	let now = gameTime(server);
	entry.putDouble("net", decayedNet(entry, now) + delta);
	entry.putLong("lastUpdate", now);
}

function reply(ctx, msg){
	ctx.source.sendSystemMessage(Text.of(msg));
}

function addEntry(ctx, itemId, price, canChange){
	let server = ctx.source.server;

	if (Item.of(itemId).isEmpty()) {
		reply(ctx, `${ERR}Unknown item: §f${itemId}`);
		return 0;
	}

	if (!setPrice(server, itemId, price, canChange)) {
		reply(ctx, `${ERR}Price must be a positive number.`);
		return 0;
	}

	reply(ctx, `${OK}Exchange set: §f${prettyName(itemId)} §7= §e${price} §6CR §8(${canChange ? "market" : "fixed"})`);
	return 1;
}

function removeEntry(ctx, itemId){
	let server = ctx.source.server;

	if (!removePrice(server, itemId)) {
		reply(ctx, `${ERR}Not in the exchange: §f${itemId}`);
		return 0;
	}

	reply(ctx, `${OK}Removed item from exchange: §f${prettyName(itemId)}`);
	return 1;
}

function listEntries(ctx){
	const server = ctx.source.server;
	const ex = getExchange(server);
	const dynamic = isDynamicPricing(server);
	let entries = []

	ex.getAllKeys().forEach(key => {
		let id = String(key);
		let entry = ex.getCompound(id);
		entries.push({ id: id, market: isMarketPriced(server, entry), sell: unitPrice(server, entry, false), buy: unitPrice(server, entry, true) });
	})

	entries.sort((a,b) => b.buy - a.buy);

	let mode = dynamic ? "§adynamic" : "§7fixed";
	reply(ctx, `${PREFIX}§7Exchange Prices §8(${entries.length}) §8[${mode}§8]`);
	entries.forEach(e => {
		let prices = e.market
			? `§7sell §e${e.sell} §7/ buy §e${e.buy} §6CR`
			: `§7= §e${e.buy} §6CR`;
		reply(ctx, ` §8• §f${prettyName(e.id)} ${prices} §8(${e.id})`);
	});

	return 1;
}


function prettyName(itemId){
	let name = String(itemId).split(":")[1].replace(/_/g, " ");
	return name.charAt(0).toUpperCase() + name.slice(1);
}

function getBalance(server, player){
	return server.persistentData.getLong("credits_" + String(player.uuid))
}

function setBalance(server, player, amount){
	server.persistentData.putLong("credits_" + String(player.uuid), amount)
}

function showBalance(ctx){
	const { server, player } = initServerPlayer(ctx);
	if (!player) return 0;

	player.tell(`${PREFIX}§7Balance: §e${getBalance(server, player)} §6CR`);
	return 1;
}

function withdraw(ctx, itemId, amount){
	const { server, player } = initServerPlayer(ctx);
	if (!player) return 0;

	let entry = getEntry(server, itemId);
	if (!entry) {
		player.tell(`${ERR}That item can't be redeemed for credits.`);
		return 0;
	}
	else if (amount > 512) {
		player.tell(`${ERR}Max withdrawal is §f512 §cat a time §7(prevents lag).`);
		return 0;
	}
	else if (isMarketPriced(server, entry) && amount > MAX_MARKET_TRADE) {
		player.tell(`${ERR}Market-priced items: max §f${MAX_MARKET_TRADE} §cper withdrawal.`);
		return 0;
	}
	else {
		let balance = getBalance(server, player);
		let cost = unitPrice(server, entry, true) * amount;
		let newBalance = balance - cost;

		if (newBalance < 0 || amount <= 0) {
			player.tell(`${ERR}Insufficient funds or invalid amount.`);
			return 0;
		}
		else {
			setBalance(server, player, newBalance);
			let stackSize = Item.of(itemId).maxStackSize;
			let origAmount = amount;
			let amountGiven = 0

			while (amount > 0) {
				amountGiven = Math.min(amount, stackSize)
				player.give(Item.of(itemId, amountGiven));
				amount -= amountGiven;
			}

			recordTrade(server, entry, origAmount);

			player.tell(`${OK}Withdrew §f${origAmount}x ${prettyName(itemId)} §7for §e${cost} §6CR`);
			player.tell(`${PREFIX}§7New balance: §e${newBalance} §6CR`);
		}
	}
	return 1;
}

function suggestExchangeITems(ctx, builder){
	const ex = getExchange(ctx.source.server);
	const typed = String(builder.remaining).toLowerCase();

	ex.getAllKeys().forEach(key => {
		let id = String(key);

		if (id.startsWith(typed) || id.split(":")[1].startsWith(typed)) builder.suggest(id);
	});

	return builder.buildFuture();
}

ServerEvents.commandRegistry(event => {
	const swap = event.commands.literal("swap")
		.executes(ctx => {

			const { server, player } = initServerPlayer(ctx);
			if (!player) return 0;

			const heldItem = {
				"id": String(player.mainHandItem.id),
				"count": player.mainHandItem.count
			}

			let entry = getEntry(server, heldItem.id);
			if (!entry) {
				player.tell(`${ERR}Hold a valid item to exchange.`);
				return 0;
			}
			else {
				let count = isMarketPriced(server, entry) ? Math.min(heldItem.count, MAX_MARKET_TRADE) : heldItem.count;
				let balance = getBalance(server, player);
				let payout = unitPrice(server, entry, false) * count;
				let newBalance = balance + payout;

				player.mainHandItem.shrink(count);
				setBalance(server, player, newBalance);
				recordTrade(server, entry, -count);

				player.tell(`${OK}Deposited §f${count}x ${prettyName(heldItem.id)} §7for §e${payout} §6CR`);
				player.tell(`${PREFIX}§7New balance: §e${newBalance} §6CR`);
			}

			return 1;
		})
		.then(
			event.commands.literal("add")
				.requires(src => src.hasPermission(2))
				.then(
					event.commands.argument("price", event.arguments.INTEGER.create(event))
						.then(
							event.commands.argument("priceCanChange", event.arguments.BOOLEAN.create(event))
								.executes(ctx => {
									let player = ctx.source.player;
									if (!player) {
										reply(ctx, `${ERR}Console must specify an item ID.`);
										return 0;
									}

									let itemId = String(player.mainHandItem.id);
									let price = event.arguments.INTEGER.getResult(ctx, "price");
									let canChange = toBool(event.arguments.BOOLEAN.getResult(ctx, "priceCanChange"));

									return addEntry(ctx, itemId, price, canChange);
								})
								.then(
									event.commands.argument("item", event.arguments.RESOURCE_LOCATION.create(event))
										.executes(ctx => addEntry(ctx, String(event.arguments.RESOURCE_LOCATION.getResult(ctx, "item")), event.arguments.INTEGER.getResult(ctx, "price"), toBool(event.arguments.BOOLEAN.getResult(ctx, "priceCanChange"))))
								)
						)
				)
		)
		.then(
			event.commands.literal("remove")
				.requires(src => src.hasPermission(2))
				.then(
					event.commands.argument("item", event.arguments.RESOURCE_LOCATION.create(event))
						.suggests((ctx, builder) => suggestExchangeITems(ctx, builder))
						.executes(ctx => removeEntry(ctx, String(event.arguments.RESOURCE_LOCATION.getResult(ctx, "item"))))
				)
		)
		.then(
			event.commands.literal("list")
				.executes(ctx => listEntries(ctx))
		)
		.then(
			event.commands.argument("item", event.arguments.RESOURCE_LOCATION.create(event))
				.suggests((ctx, builder) => suggestExchangeITems(ctx, builder))
				.then(
					event.commands.argument("amount", event.arguments.INTEGER.create(event))
						.executes(ctx => withdraw(ctx, String(event.arguments.RESOURCE_LOCATION.getResult(ctx, "item")), event.arguments.INTEGER.getResult(ctx, "amount")))
				)
		);
	event.register(swap);

	const pay = event.commands.literal("pay")
		.then(
			event.commands.argument("target", event.arguments.PLAYER.create(event))
				.then(
					event.commands.argument("amount", event.arguments.INTEGER.create(event))
						.executes(ctx => {
							const { server, player } = initServerPlayer(ctx);
							if (!player) return 0;

							const target = event.arguments.PLAYER.getResult(ctx, "target");
							const amount = event.arguments.INTEGER.getResult(ctx, "amount");

							let senderBalance = getBalance(server, player);

							if (String(target.uuid) === String(player.uuid) || amount > senderBalance || amount <= 0) {
								player.tell(`${ERR}Invalid transaction.`);
								return 0;
							}
							else {
								let receiverBalance = getBalance(server, target);

								setBalance(server, player, (senderBalance - amount));
								setBalance(server, target, (receiverBalance + amount));

								player.tell(`${OK}Sent §e${amount} §6CR §7→ §f${target.username}`);
								target.tell(`${OK}Received §e${amount} §6CR §7← §f${player.username}`);
							}
							return 1;
						})
				)
		);
	event.register(pay);

	const cloudBank = event.commands.literal("cloudbank")
		.executes(ctx => showBalance(ctx))
		.then(
			event.commands.literal("dynamicpricing")
				.requires(src => src.hasPermission(2))
				.executes(ctx => {
					let on = isDynamicPricing(ctx.source.server);
					reply(ctx, `${PREFIX}§7Dynamic pricing is ${on ? "§aON" : "§cOFF"}`);
					return 1;
				})
				.then(
					event.commands.argument("enabled", event.arguments.BOOLEAN.create(event))
						.executes(ctx => {
							let enabled = toBool(event.arguments.BOOLEAN.getResult(ctx, "enabled"));
							setDynamicPricing(ctx.source.server, enabled);
							reply(ctx, `${OK}Dynamic pricing ${enabled ? "§aenabled" : "§cdisabled"}`);
							return 1;
						})
				)
		)
		.then(
			event.commands.literal("resetmarket")
				.requires(src => src.hasPermission(2))
				.executes(ctx => {
					reply(ctx, `${ERR}This wipes every market item and its price history. Run §f/cloudbank resetmarket confirm §cto proceed.`);
					return 0;
				})
				.then(
					event.commands.literal("confirm")
						.executes(ctx => {
							ctx.source.server.persistentData.remove("market");
							reply(ctx, `${OK}Market reset. It now holds only the default diamond.`);
							return 1;
						})
				)
		);
	event.register(cloudBank);

	const balance = event.commands.literal("balance")
		.executes(ctx => showBalance(ctx));
	event.register(balance);
})
