// basic colors for the zip categories
var palette = d3.schemeTableau10;
var colors = {
    "Gap": palette[4],
    "Healthy Cluster": palette[0],
    "Saturated": palette[2],
    "Low Demand": palette[9]
};
var categoryNames = {
    gap: "Gap",
    healthy_cluster: "Healthy Cluster",
    saturated: "Saturated",
    low_demand: "Low Demand"
};
var noDataColor = "#bdbdbd";
var formatRisk = d3.format(".0%");
var formatSent = d3.format(".2f");

// selected zip codes will stay in the same a to e slots
var letters = ["A", "B", "C", "D", "E"];
var selectedZip = [null, null, null, null, null];
var selectedZipData = d3.map();

var zipMap = d3.select("#map");
var mapContent = zipMap.append("g");
var streetLayer = mapContent.append("g").style("pointer-events", "none");

// gray background is only for the places without the zip result
var mapDefs = zipMap.append("defs");
var grayMask = mapDefs.append("mask")
    .attr("id", "gray-mask")
    .attr("maskUnits", "userSpaceOnUse")
    .attr("maskContentUnits", "userSpaceOnUse")
    .attr("x", -2000).attr("y", -2000)
    .attr("width", 5000).attr("height", 5000);
grayMask.append("rect")
    .attr("x", -2000).attr("y", -2000)
    .attr("width", 5000).attr("height", 5000)
    .attr("fill", "white");
var grayLayer = mapContent.append("g")
    .attr("mask", "url(#gray-mask)")
    .style("pointer-events", "none");
grayLayer.append("rect")
    .attr("class", "no-data-shade")
    .attr("x", -2000).attr("y", -2000)
    .attr("width", 5000).attr("height", 5000);

var zipLayer = mapContent.append("g");
var districtLayer = mapContent.append("g").style("pointer-events", "none");
var restaurantLayer = mapContent.append("g");
var zipLabelLayer = mapContent.append("g").style("pointer-events", "none");
var zipTooltip = d3.select("#zip-tooltip");

var districtColor = d3.scaleSequential(d3.interpolateViridis).domain([0, 1]);
var districtLine = d3.line().curve(d3.curveLinearClosed);

// these are the original files from the team
var zipAreas = [];
var zipResults = [];
var districtData = [];
var restaurantData = [];
var restaurantDistrictData = [];

var cityZips = {};
var cityRestaurants = [];
var topRestaurants = [];
var districtsOnMap = [];
var zipBoundaries = [];
var zipDistricts = {};
var mapProjection = null;
var zipPath = null;

// get the outside line from foberta's district polygon
function readDistrictPolygon(wkt) {
    if (!wkt || wkt.indexOf("POLYGON ((") !== 0) return [];
    var inside = wkt.slice(wkt.indexOf("((") + 2, wkt.indexOf(")"));
    return inside.split(",").map(function(pair) {
        var point = pair.trim().split(/\s+/);
        return [+point[0], +point[1]];
    }).filter(function(point) {
        return isFinite(point[0]) && isFinite(point[1]);
    });
}

function getOpportunity(row) {
    return row && categoryNames[row.category] ? categoryNames[row.category] : "No data";
}

function hasOpportunity(zip) {
    return getOpportunity(selectedZipData.get(String(zip))) !== "No data";
}

// draw the street map with the same zoom as the zip map
function drawStreetMap() {
    if (!mapProjection) return;

    var zoom = d3.zoomTransform(zipMap.node());
    var view = zipMap.node().viewBox.baseVal;
    var screenWidth = zipMap.node().getBoundingClientRect().width / view.width;
    var worldSize = 2 * Math.PI * mapProjection.scale();
    var level = Math.round(Math.log2(worldSize * zoom.k * screenWidth / 256));
    level = Math.max(0, Math.min(18, level));

    var tilesAcross = Math.pow(2, level);
    var tileSize = worldSize / tilesAcross;
    var center = mapProjection.translate();
    var left = center[0] - worldSize / 2;
    var top = center[1] - worldSize / 2;
    var start = zoom.invert([0, 0]);
    var end = zoom.invert([view.width, view.height]);
    var xStart = Math.max(0, Math.floor((start[0] - left) / tileSize));
    var xEnd = Math.min(tilesAcross - 1, Math.floor((end[0] - left) / tileSize));
    var yStart = Math.max(0, Math.floor((start[1] - top) / tileSize));
    var yEnd = Math.min(tilesAcross - 1, Math.floor((end[1] - top) / tileSize));
    var tiles = [];

    for (var y = yStart; y <= yEnd; y++) {
        for (var x = xStart; x <= xEnd; x++) {
            tiles.push({x: x, y: y, z: level});
        }
    }

    var images = streetLayer.selectAll("image.street-tile")
        .data(tiles, function(d) { return d.z + "/" + d.x + "/" + d.y; });
    images.exit().remove();
    images.enter().append("image").attr("class", "street-tile")
        .merge(images)
        .attr("x", function(d) { return left + d.x * tileSize; })
        .attr("y", function(d) { return top + d.y * tileSize; })
        .attr("width", tileSize + 0.2)
        .attr("height", tileSize + 0.2)
        .attr("xlink:href", function(d) {
            return "https://tile.openstreetmap.org/" + d.z + "/" + d.x + "/" + d.y + ".png";
        });
}

// check if two lines meet, this helps when a district crosses a zip
function linesCross(a, b, c, d) {
    var ab1 = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    var ab2 = (b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0]);
    var cd1 = (d[0] - c[0]) * (a[1] - c[1]) - (d[1] - c[1]) * (a[0] - c[0]);
    var cd2 = (d[0] - c[0]) * (b[1] - c[1]) - (d[1] - c[1]) * (b[0] - c[0]);
    return ab1 * ab2 < 0 && cd1 * cd2 < 0;
}

// find the districts overlapping one zip code
function getZipDistricts(zip) {
    zip = String(zip);
    if (zipDistricts[zip]) return zipDistricts[zip];

    var feature = zipBoundaries.find(function(d) {
        return String(d.properties.zcta) === zip;
    });
    if (!feature || !mapProjection) return [];

    var geometry = feature.geometry;
    var polygons = geometry.type === "MultiPolygon" ? geometry.coordinates : [geometry.coordinates];
    var zipRings = polygons.map(function(p) {
        return p[0].map(function(point) { return mapProjection(point); });
    });

    var matches = districtsOnMap.filter(function(district) {
        return zipRings.some(function(ring) {
            var xs = d3.extent(ring, function(p) { return p[0]; });
            var ys = d3.extent(ring, function(p) { return p[1]; });
            var box = district.screenBBox;
            if (xs[1] < box[0] || xs[0] > box[2] || ys[1] < box[1] || ys[0] > box[3]) {
                return false;
            }
            if (ring.some(function(p) { return d3.polygonContains(district.screenRing, p); })) return true;
            if (district.screenRing.some(function(p) { return d3.polygonContains(ring, p); })) return true;
            for (var i = 0; i < ring.length - 1; i++) {
                for (var j = 0; j < district.screenRing.length - 1; j++) {
                    if (linesCross(ring[i], ring[i + 1], district.screenRing[j], district.screenRing[j + 1])) return true;
                }
            }
            return false;
        });
    });

    matches.sort(function(a, b) { return b.health - a.health; });
    zipDistricts[zip] = matches;
    return matches;
}

// find the district under the mouse, only used for the tooltip
function findDistrict(mousePoint) {
    if (!d3.select("#show-districts").property("checked")) return null;
    var matches = districtsOnMap.filter(function(d) {
        return mousePoint[0] >= d.screenBBox[0] && mousePoint[0] <= d.screenBBox[2] &&
            mousePoint[1] >= d.screenBBox[1] && mousePoint[1] <= d.screenBBox[3] &&
            d3.polygonContains(d.screenRing, mousePoint);
    });
    if (!matches.length) return null;
    matches.sort(function(a, b) {
        var ax = mousePoint[0] - a.screenCenter[0];
        var ay = mousePoint[1] - a.screenCenter[1];
        var bx = mousePoint[0] - b.screenCenter[0];
        var by = mousePoint[1] - b.screenCenter[1];
        return ax * ax + ay * ay - bx * bx - by * by;
    });
    return matches[0];
}

function districtNumber(district) {
    return district.id.split("|").pop();
}

function drawDistricts(city, cuisine) {
    districtsOnMap = [];
    if (cuisine) {
        districtsOnMap = districtData.filter(function(d) {
            return d.metro === city && d.cuisine === cuisine && d.outline.length >= 3;
        }).map(function(d) {
            var ring = d.outline.map(function(point) { return mapProjection(point); });
            var xs = ring.map(function(point) { return point[0]; });
            var ys = ring.map(function(point) { return point[1]; });
            return {
                id: d.id,
                health: d.health,
                closure: d.closure,
                stars: d.stars,
                count: d.count,
                screenRing: ring,
                screenCenter: mapProjection([d.lon, d.lat]),
                screenBBox: [d3.min(xs), d3.min(ys), d3.max(xs), d3.max(ys)],
                hasData: false
            };
        });
    }

    var show = d3.select("#show-districts").property("checked");
    var shapes = districtLayer.selectAll("g.food-district")
        .data(show ? districtsOnMap : [], function(d) { return d.id; });
    shapes.exit().remove();

    var added = shapes.enter().append("g").attr("class", "food-district");
    added.append("path").attr("class", "district-fill");
    added.append("path").attr("class", "district-halo");
    added.append("path").attr("class", "district-outline");
    added.append("text").attr("class", "district-number");
    shapes = added.merge(shapes);

    shapes.select(".district-fill")
        .attr("d", function(d) { return districtLine(d.screenRing); })
        .attr("fill", function(d) { return districtColor(d.health); });
    shapes.select(".district-halo")
        .attr("d", function(d) { return districtLine(d.screenRing); });
    shapes.select(".district-outline")
        .attr("d", function(d) { return districtLine(d.screenRing); })
        .attr("stroke", function(d) { return districtColor(d.health); });
    shapes.select(".district-number")
        .text(function(d) { return districtNumber(d); });
    resizeDistrictNumbers();
}

// keep the district number in the same size when zooming
function resizeDistrictNumbers() {
    var scale = d3.zoomTransform(zipMap.node()).k;
    districtLayer.selectAll(".district-number")
        .attr("transform", function(d) {
            return "translate(" + d.screenCenter[0] + "," + d.screenCenter[1] + ") scale(" + (1 / scale) + ")";
        });
}

function drawRestaurants(city, cuisine) {
    cityRestaurants = [];
    topRestaurants = [];
    var restaurantDistricts = {};
    var districtLookup = {};

    districtsOnMap.forEach(function(d) { districtLookup[d.id] = d; });
    restaurantDistrictData.forEach(function(row) {
        if (row.cuisine === cuisine && districtLookup[row.district_id]) {
            restaurantDistricts[row.business_id] = districtLookup[row.district_id];
        }
    });

    if (cuisine) {
        cityRestaurants = restaurantData.filter(function(r) {
            return r.metro === city && cityZips[city].has(r.zip);
        });
    }

    cityRestaurants.forEach(function(r) {
        r.district = r.active && r.cuisines.indexOf(cuisine) >= 0
            ? restaurantDistricts[r.id] || null : null;
    });

    // use the review count first, star rating is for the tie
    topRestaurants = cityRestaurants.filter(function(r) {
        return r.district && r.isOpen && r.reviews > 0 && isFinite(r.stars);
    }).sort(function(a, b) {
        return b.reviews - a.reviews || b.stars - a.stars;
    });

    var show = d3.select("#show-restaurants").property("checked");
    var dots = restaurantLayer.selectAll("circle.restaurant-dot")
        .data(show ? cityRestaurants.filter(function(r) { return !!r.district; }) : [], function(r) { return r.id; });
    dots.exit().remove();

    dots.enter().append("circle").attr("class", "restaurant-dot")
        .merge(dots)
        .attr("cx", function(r) { return mapProjection([r.lon, r.lat])[0]; })
        .attr("cy", function(r) { return mapProjection([r.lon, r.lat])[1]; })
        .classed("no-data-district-dot", function(r) { return !r.district.hasData; })
        .style("fill", function(r) { return districtColor(r.district.health); })
        .on("mousemove", function(r) {
            if (!r.district.hasData) return;
            districtLayer.selectAll(".district-outline")
                .classed("hovered", function(d) { return d.id === r.district.id; });
            zipTooltip.style("display", "block")
                .style("left", (d3.event.pageX + 12) + "px")
                .style("top", (d3.event.pageY + 12) + "px")
                .html("");
            zipTooltip.append("strong").text(r.name);
            zipTooltip.append("div").attr("class", "restaurant-tooltip-meta")
                .text("ZIP " + r.zip + " · District " + districtNumber(r.district));
            zipTooltip.append("p").text(r.reviews + " reviews · ★ " + formatSent(r.stars));
            zipTooltip.append("p").text("District Health: " + formatSent(r.district.health));
        })
        .on("mouseleave", function() {
            zipTooltip.style("display", "none");
            districtLayer.selectAll(".district-outline").classed("hovered", false);
        })
        .on("click", function(r) {
            zipLayer.selectAll("path.zip-area")
                .filter(function(zip) { return String(zip.properties.zcta) === r.zip; })
                .dispatch("click");
        });

    resizeRestaurantDots();
}

// the dot size should not change when the user zooms
function resizeRestaurantDots() {
    var matrix = restaurantLayer.node().getScreenCTM();
    if (!matrix) return;
    var scale = Math.sqrt(matrix.a * matrix.a + matrix.b * matrix.b);
    if (!scale) return;
    restaurantLayer.selectAll("circle.restaurant-dot")
        .attr("r", 4.5 / scale);
}

function drawZipLetters() {
    if (!zipPath) return;
    var selected = zipBoundaries.filter(function(d) {
        return selectedZip.indexOf(String(d.properties.zcta)) >= 0;
    });
    var labels = zipLabelLayer.selectAll("g.zip-marker")
        .data(selected, function(d) { return String(d.properties.zcta); });
    labels.exit().remove();
    var added = labels.enter().append("g").attr("class", "zip-marker");
    added.append("circle").attr("r", 13);
    added.append("text").attr("text-anchor", "middle").attr("dy", "0.35em");
    labels = added.merge(labels);

    var zoom = d3.zoomTransform(zipMap.node()).k;
    labels.attr("transform", function(d) {
        var center = zipPath.centroid(d);
        return "translate(" + center[0] + "," + center[1] + ") scale(" + (1 / zoom) + ")";
    });
    labels.select("text").text(function(d) {
        return letters[selectedZip.indexOf(String(d.properties.zcta))];
    });
}

function showZipTooltip(feature) {
    var zip = String(feature.properties.zcta);
    var row = selectedZipData.get(zip);
    var district = findDistrict(d3.mouse(zipLayer.node()));
    var risk = row && row.avg_closure_risk !== "" ? formatRisk(+row.avg_closure_risk) : "-";
    var sentiment = row && row.avg_sentiment !== "" ? formatSent(+row.avg_sentiment) : "-";

    districtLayer.selectAll(".district-outline")
        .classed("hovered", function(d) { return district && d.id === district.id; });

    zipTooltip.style("display", "block")
        .style("left", (d3.event.pageX + 12) + "px")
        .style("top", (d3.event.pageY + 12) + "px")
        .html("");
    zipTooltip.append("strong").text("ZIP " + zip);
    if (!hasOpportunity(zip)) {
        zipTooltip.append("div").attr("class", "no-data-tooltip")
            .text("No opportunity data · Cannot select");
        return;
    }
    zipTooltip.append("p").html("<span>Predicted Closure Risk</span><b>" + risk + "</b>");
    zipTooltip.append("p").html("<span>Sentiment</span><b>" + sentiment + "</b>");
    zipTooltip.append("p").html("<span>Opportunity</span><b>" + getOpportunity(row) + "</b>");
    if (district) {
        var districtInfo = zipTooltip.append("div").attr("class", "tooltip-district");
        districtInfo.append("strong").text("Food District " + districtNumber(district));
        districtInfo.append("p").html("<span>District Health</span><b>" + formatSent(district.health) + "</b>");
        districtInfo.append("p").html("<span>Actual Closure Rate</span><b>" + formatRisk(district.closure) + "</b>");
        districtInfo.append("p").html("<span>Average Stars</span><b>" + (isNaN(district.stars) ? "-" : formatSent(district.stars)) + "</b>");
        districtInfo.append("p").html("<span>Restaurants</span><b>" + district.count + "</b>");
    }
}

function selectZip(zip) {
    zip = String(zip);
    if (!hasOpportunity(zip)) return;
    var index = selectedZip.indexOf(zip);
    if (index !== -1) {
        selectedZip[index] = null;
    } else {
        var empty = selectedZip.indexOf(null);
        if (empty !== -1) selectedZip[empty] = zip;
    }
    updateDashboard();
}

// refresh the map when city or cuisine changes
function drawMap() {
    var city = d3.select("#city input:checked").property("value");
    var cuisine = d3.select("#cuisine-select").property("value");
    if (!city) return;

    d3.select("#map-title").text(city + ": " + (cuisine || "Select Cuisine"));
    d3.select("#show-districts").property("disabled", !cuisine);
    d3.select("#show-restaurants").property("disabled", !cuisine);
    d3.select(".district-legend").style("display", cuisine ? null : "none");

    selectedZipData.clear();
    zipResults.forEach(function(row) {
        if (row.city === city && row.cuisine === cuisine) {
            selectedZipData.set(String(row.postal_code), row);
        }
    });

    zipBoundaries = zipAreas.filter(function(feature) {
        return feature.properties.metro === city && cityZips[city].has(String(feature.properties.zcta));
    });
    if (!zipBoundaries.length) return;

    d3.select("#status").text(cuisine
        ? zipBoundaries.length + " ZIPs in city data; " + selectedZipData.keys().length + " with " + cuisine + " results."
        : "Select a cuisine to see food districts.");

    var mapFrame = document.querySelector(".map-frame");
    var width = mapFrame.clientWidth || 900;
    var height = mapFrame.clientHeight || 550;
    var viewHeight = Math.round(900 * height / width);
    zipMap.attr("viewBox", "0 0 900 " + viewHeight);

    mapProjection = d3.geoMercator().fitExtent([[20, 20], [880, viewHeight - 20]], {
        type: "FeatureCollection", features: zipBoundaries
    });
    zipPath = d3.geoPath().projection(mapProjection);
    drawStreetMap();

    // black parts of this mask keep the zip data area clear
    var hasDataZips = zipBoundaries.filter(function(feature) {
        return !cuisine || hasOpportunity(feature.properties.zcta);
    });
    var maskPaths = grayMask.selectAll("path").data(hasDataZips);
    maskPaths.exit().remove();
    maskPaths.enter().append("path").merge(maskPaths)
        .attr("d", zipPath).attr("fill", "black");

    zipDistricts = {};
    drawDistricts(city, cuisine);

    // if just one zip overlaps, keep the whole district clear
    districtsOnMap.forEach(function(d) { d.hasData = false; });
    hasDataZips.forEach(function(feature) {
        getZipDistricts(feature.properties.zcta).forEach(function(d) {
            d.hasData = true;
        });
    });
    districtLayer.selectAll("g.food-district")
        .classed("no-data-district", function(d) { return !d.hasData; });

    drawRestaurants(city, cuisine);

    var paths = zipLayer.selectAll("path.zip-area")
        .data(zipBoundaries, function(d) { return String(d.properties.zcta); });
    paths.exit().remove();
    paths.enter().append("path").attr("class", "zip-area")
        .merge(paths)
        .attr("d", zipPath)
        .classed("clickable", function(d) { return !!cuisine && hasOpportunity(d.properties.zcta); })
        .classed("no-data-zip", function(d) { return !!cuisine && !hasOpportunity(d.properties.zcta); })
        .style("fill", function(d) {
            var row = selectedZipData.get(String(d.properties.zcta));
            return colors[getOpportunity(row)] || noDataColor;
        })
        .on("mousemove", showZipTooltip)
        .on("mouseleave", function() {
            zipTooltip.style("display", "none");
            districtLayer.selectAll(".district-outline").classed("hovered", false);
        })
        .on("click", function(d) {
            if (!cuisine) return;
            selectZip(d.properties.zcta);
        });

    updateDashboard();
}

function showSummary(id, item, field, format) {
    var box = d3.select(id).html("");
    if (!item) { box.text("-"); return; }
    box.append("span").text(format(+item.row[field]));
    box.append("span").attr("class", "summary-letter").text(item.letter);
    box.append("small").attr("class", "summary-zip").text("ZIP " + item.zip);
}

function updateDashboard() {
    zipLayer.selectAll("path.zip-area").each(function(d) {
        var zip = String(d.properties.zcta);
        var isSelected = selectedZip.indexOf(zip) >= 0;
        d3.select(this).classed("selected", isSelected);
        if (isSelected) d3.select(this).raise();
    });
    drawZipLetters();

    var slots = d3.select("#slots").html("");
    for (var i = 0; i < 5; i++) {
        var zip = selectedZip[i];
        var card = slots.append("div").attr("class", zip ? "slot" : "slot is-empty");
        if (!zip) {
            card.html('<div class="slot-head"><span class="slot-letter">' + letters[i] +
                '</span></div><p class="empty-label">Empty slot</p>');
            continue;
        }

        var row = selectedZipData.get(zip);
        var category = getOpportunity(row);
        var barColor = colors[category] || noDataColor;
        var hasSent = row.avg_sentiment !== "";
        var hasRisk = row.avg_closure_risk !== "";
        var sentiment = hasSent ? +row.avg_sentiment : 0;
        var risk = hasRisk ? +row.avg_closure_risk : 0;
        var sentWidth = hasSent ? (sentiment + 1) / 2 * 100 : 0;
        var riskWidth = hasRisk ? risk * 100 : 0;

        card.html(
            '<div class="slot-head"><span class="slot-letter">' + letters[i] + '</span>' +
            '<strong>ZIP ' + zip + '</strong>' +
            '<button class="slot-clear" data-index="' + i + '">Clear</button></div>' +
            '<p class="opportunity-label" style="border-left:4px solid ' + barColor + '">' + category + '</p>' +
            '<div class="metric"><span>Sentiment</span><strong>' + (hasSent ? formatSent(sentiment) : '-') + '</strong></div>' +
            '<div class="bar-bg"><div class="bar-fill" style="width:' + sentWidth + '%;background:' + barColor + '"></div></div>' +
            '<div class="metric"><span>Predicted Closure Risk</span><strong>' + (hasRisk ? formatRisk(risk) : '-') + '</strong></div>' +
            '<div class="bar-bg"><div class="bar-fill" style="width:' + riskWidth + '%;background:' + barColor + '"></div></div>'
        );

        card.append("h4").text("Top 3 Restaurants");
        var topThree = topRestaurants.filter(function(r) { return r.zip === zip; }).slice(0, 3);
        if (!topThree.length) {
            card.append("p").attr("class", "empty-restaurants")
                .text("No district restaurants in this ZIP.");
        }
        topThree.forEach(function(r, j) {
            var item = card.append("div").attr("class", "zip-restaurant");
            item.append("span").attr("class", "restaurant-rank").text((j + 1) + ".");
            var details = item.append("div");
            details.append("strong").text(r.name).attr("title", r.name);
            details.append("span").attr("class", "restaurant-rating")
                .text(r.reviews + " reviews · ★ " + formatSent(r.stars));
        });
    }

    slots.selectAll(".slot-clear").on("click", function() {
        var index = +d3.select(this).attr("data-index");
        selectedZip[index] = null;
        updateDashboard();
    });

    var selectedRows = selectedZip.map(function(zip, i) {
        return zip ? {zip: zip, letter: letters[i], row: selectedZipData.get(zip)} : null;
    }).filter(function(d) { return d; });

    d3.select("#selected-count").text(selectedRows.length + " of 5 ZIPs selected");
    d3.select("#selected-summary").text(selectedRows.length
        ? selectedRows.map(function(d) { return d.letter + ": ZIP " + d.zip; }).join(" · ")
        : "Click ZIPs on the map to compare them.");

    var riskRows = selectedRows.filter(function(d) { return d.row.avg_closure_risk !== ""; })
        .sort(function(a, b) { return +a.row.avg_closure_risk - +b.row.avg_closure_risk; });
    var sentimentRows = selectedRows.filter(function(d) { return d.row.avg_sentiment !== ""; })
        .sort(function(a, b) { return +a.row.avg_sentiment - +b.row.avg_sentiment; });

    showSummary("#lowest-risk", riskRows[0], "avg_closure_risk", formatRisk);
    showSummary("#highest-risk", riskRows[riskRows.length - 1], "avg_closure_risk", formatRisk);
    showSummary("#lowest-sentiment", sentimentRows[0], "avg_sentiment", formatSent);
    showSummary("#highest-sentiment", sentimentRows[sentimentRows.length - 1], "avg_sentiment", formatSent);

    // compare only the districts touching selected zip codes
    var relatedDistricts = [];
    selectedRows.forEach(function(item) {
        getZipDistricts(item.zip).forEach(function(d) {
            if (!relatedDistricts.some(function(x) { return x.id === d.id; })) relatedDistricts.push(d);
        });
    });
    relatedDistricts.sort(function(a, b) { return b.health - a.health; });
    var bestDistrict = relatedDistricts[0];

    var districtList = d3.select("#district-list").html("");
    if (!bestDistrict) {
        districtList.append("p").text(selectedRows.length
            ? "No overlapping food district for these ZIPs."
            : "Select ZIPs to see the healthiest district.");
    } else {
        var districtItem = districtList.append("div").attr("class", "district-item");
        var districtHead = districtItem.append("div").attr("class", "district-item-head");

        districtHead.append("strong")
            .style("border-left", "4px solid " + districtColor(bestDistrict.health))
            .text("District " + districtNumber(bestDistrict));

        districtHead.append("small").attr("class", "district-rank")
            .text(relatedDistricts.length > 1 ? "Best of " + relatedDistricts.length + " districts" : "Overlapping district");

        // show each district number in a small card
        var districtCards = districtItem.append("div").attr("class", "district-metrics");

        var healthCard = districtCards.append("div").attr("class", "district-metric health-card")
            .style("background", districtColor(bestDistrict.health))
            .style("color", bestDistrict.health >= 0.6 ? "#172b35" : "white");

        healthCard.append("span").text("Health");
        healthCard.append("strong").text(formatSent(bestDistrict.health));

        var closureCard = districtCards.append("div").attr("class", "district-metric");
        closureCard.append("span").text("Actual Closure");
        closureCard.append("strong").text(formatRisk(bestDistrict.closure));

        var countCard = districtCards.append("div").attr("class", "district-metric");
        countCard.append("span").text("Restaurants");
        countCard.append("strong").text(bestDistrict.count);

        var starsCard = districtCards.append("div").attr("class", "district-metric");
        starsCard.append("span").text("Avg. Stars");
        starsCard.append("strong").text(isNaN(bestDistrict.stars) ? "-" : "★ " + formatSent(bestDistrict.stars));
    }

    // right side top 5 must be from selected zips and best district
    var topList = d3.select("#top-restaurants").html("");
    var topFive = bestDistrict ? topRestaurants.filter(function(r) {
        return selectedZip.indexOf(r.zip) >= 0 && r.district.id === bestDistrict.id;
    }).slice(0, 5) : [];

    if (!topFive.length) {
        topList.append("p").text(bestDistrict
            ? "No restaurants found in this district and selected ZIPs."
            : "Select ZIPs to see top restaurants.");
    }
    topFive.forEach(function(r, i) {
        var item = topList.append("div").attr("class", "top-restaurant-row");
        item.append("span").text((i + 1) + ".");
        var details = item.append("div");
        details.append("strong").text(r.name).attr("title", r.name);
        details.append("small").text("District " + districtNumber(r.district) + " · ZIP " + r.zip);
        item.append("span").text(r.reviews + " reviews · ★ " + formatSent(r.stars));
    });
}

// set up the map zoom only one time
var mapZoom = d3.zoom().scaleExtent([1, 64]).on("zoom", function() {
    var zoom = d3.event.transform;
    mapContent.attr("transform", zoom);
    drawStreetMap();
    resizeRestaurantDots();
    resizeDistrictNumbers();
    drawZipLetters();
    d3.select("#zoom-in").property("disabled", zoom.k >= 64);
    d3.select("#zoom-out").property("disabled", zoom.k <= 1);
});
zipMap.call(mapZoom);
d3.select("#zoom-in").on("click", function() { zipMap.call(mapZoom.scaleBy, 2); });
d3.select("#zoom-out").on("click", function() { zipMap.call(mapZoom.scaleBy, 0.5); });

// load the original five data files, nothing new is needed
Promise.all([
    d3.json("data/zip_areas.geojson"),
    d3.csv("data/aggregated_closure_sentiment_category.csv"),
    d3.csv("data/districts.csv"),
    d3.csv("data/restaurants.csv"),
    d3.csv("data/restaurant_districts.csv")
]).then(function(files) {
    zipAreas = files[0].features;
    zipResults = files[1];
    districtData = files[2].map(function(d) {
        return {
            id: d.district_id, metro: d.metro, cuisine: d.cuisine,
            health: +d.district_health, closure: +d.closure_rate,
            count: +d.n_restaurants, stars: d.mean_stars === "" ? NaN : +d.mean_stars,
            lon: +d.center_lon, lat: +d.center_lat,
            outline: readDistrictPolygon(d.outline_wkt)
        };
    });
    restaurantData = files[3].map(function(r) {
        return {
            id: r.business_id, name: r.name, metro: r.metro, zip: String(r.zcta),
            lon: +r.longitude, lat: +r.latitude,
            cuisines: r.cuisines.split("; "), active: r.active_in_window === "True",
            isOpen: r.is_open === "1", reviews: +r.reviews_in_window,
            stars: r.stars_in_window === "" ? NaN : +r.stars_in_window,
            district: null
        };
    }).filter(function(r) { return isFinite(r.lat) && isFinite(r.lon); });
    restaurantDistrictData = files[4];

    // zip coverage is from the city data, across all cuisines
    zipResults.forEach(function(row) {
        if (!cityZips[row.city]) cityZips[row.city] = new Set();
        cityZips[row.city].add(String(row.postal_code));
    });

    var cities = d3.set(zipResults, function(row) { return row.city; }).values().sort();
    var buttons = d3.select("#city .filter-options").selectAll("label")
        .data(cities).enter().append("label");
    buttons.append("input").attr("type", "radio").attr("name", "city")
        .attr("value", function(city) { return city; })
        .property("checked", function(city, i) {
            return city === "Philadelphia" || (i === 0 && cities.indexOf("Philadelphia") === -1);
        });
    buttons.append("span").text(function(city) { return city; });

    function updateCuisineOptions() {
        var city = d3.select("#city input:checked").property("value");
        var cuisines = d3.set(zipResults.filter(function(row) {
            return row.city === city;
        }), function(row) { return row.cuisine; }).values().sort();
        var select = d3.select("#cuisine-select").html("");
        select.append("option").attr("value", "").text("Select Cuisine");
        select.selectAll("option.cuisine-option").data(cuisines).enter()
            .append("option").attr("class", "cuisine-option")
            .attr("value", function(c) { return c; })
            .text(function(c) { return c; });
    }

    updateCuisineOptions();

    d3.selectAll("#city input").on("change", function() {
        selectedZip = [null, null, null, null, null];
        updateCuisineOptions();
        zipMap.call(mapZoom.transform, d3.zoomIdentity);
        drawMap();
    });
    d3.select("#cuisine-select").on("change", function() {
        selectedZip = [null, null, null, null, null];
        drawMap();
    });
    d3.select("#show-districts").on("change", drawMap);
    d3.select("#show-restaurants").on("change", drawMap);
    window.addEventListener("resize", drawMap);
    drawMap();
}).catch(function(error) {
    console.error("could not load the dashboard files", error);
    d3.select("#status").text("Data could not load. Please run python3 -m http.server 8000.");
});

// the legend uses light colors, like the actual zip map
var legendNames = Object.keys(colors).concat(["No data"]);
var legend = d3.select("#legend").selectAll("span")
    .data(legendNames).enter().append("span");
legend.append("i").attr("class", "legend-color-box")
    .style("background", function(name) {
        return name === "No data" ? "#c5c8ca" : d3.interpolateRgb("#e4e4e4", colors[name])(0.16);
    });
legend.append("b").text(function(name) { return name; });
